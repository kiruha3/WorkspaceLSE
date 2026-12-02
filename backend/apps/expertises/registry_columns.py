from dataclasses import dataclass

from django.contrib.postgres.aggregates import StringAgg
from django.contrib.postgres.expressions import ArraySubquery
from django.db.models import Case, Count, DateField, Exists, F, Func, OuterRef, Q, Subquery, TextField, Value, When
from django.db.models.functions import Cast, Coalesce, Collate, Concat, NullIf
from django.db.models.lookups import IContains
from rest_framework import serializers

from apps.common.ordering import ordered_rows, ordering_key
from .calendar_query import with_calendar_days, with_work_end
from .models import (
    DeadlineEvent, ExpertAssignment, HistoricalParticipant, HistoricalUnresolvedAllocation,
    ResultRevision, Suspension, UnresolvedAllocation, WorkClosure,
)
from .policies import expertise_scope_queryset


@dataclass(frozen=True)
class Column:
    kind: str
    expression: object


def history(field):
    return Case(When(origin_kind='historical', then=F(f'historical__{field}')))


def case_fact(field, *, live_field=None, default=None):
    return Case(
        When(case_details__pk__isnull=False, then=F(f'case_details__{live_field or field}')),
        When(origin_kind='historical', then=F(f'historical__{field}')),
        default=default, output_field=TextField(),
    )


def executors():
    assignments = ExpertAssignment.objects.filter(expertise_id=OuterRef('pk'))
    current = assignments.filter(ended_at__isnull=True).order_by('employee__full_name', 'employee_id')
    historical = HistoricalParticipant.objects.filter(history__expertise_id=OuterRef('pk')).order_by('employee__full_name', 'employee_id')
    return Case(
        When(Exists(assignments), then=ArraySubquery(current.values('employee__full_name'))),
        When(origin_kind='historical', then=ArraySubquery(historical.values('employee__full_name'))),
        default=ArraySubquery(current.values('employee__full_name')),
    )


def result_queries():
    return (
        WorkClosure.objects.filter(expertise_id=OuterRef('pk')).order_by('-number'),
        ResultRevision.objects.filter(expertise_id=OuterRef('pk')).order_by('-number'),
    )


def result_value(closure, revision, historical):
    return Case(
        When(Q(state__in=('completed', 'without_execution')) & Exists(closure), then=Subquery(closure[:1])),
        When(Exists(revision), then=Subquery(revision[:1])),
        default=historical,
    )


def result_fact(field, historical_field=None):
    closure, revision = result_queries()
    return result_value(closure.values(f'result__{field}'), revision.values(field), history(historical_field or field))


def allocation_summary(allocations, relation):
    comment = Case(
        When(comment='', then=Value('')),
        default=Concat(Value(' — '), 'comment', output_field=TextField()),
        output_field=TextField(),
    )
    line = Concat('reason__name', Value(': '), Cast('count', TextField()), comment, output_field=TextField())
    grouped = allocations.order_by().values(relation).annotate(
        summary=StringAgg(line, delimiter='\n', order_by=('reason__code', 'id')),
    )
    return Subquery(grouped.values('summary'), output_field=TextField())


def unresolved_reason():
    closure, revision = result_queries()
    accepted = allocation_summary(UnresolvedAllocation.objects.filter(result_id=OuterRef('result_id')), 'result_id')
    current = allocation_summary(UnresolvedAllocation.objects.filter(result_id=OuterRef('pk')), 'result_id')
    imported = allocation_summary(
        HistoricalUnresolvedAllocation.objects.filter(history_id=OuterRef('historical__pk')), 'history_id',
    )
    imported_reason = Coalesce(imported, NullIf('historical__unresolved_reason_raw', Value(''), output_field=TextField()))
    imported_summary = Func(
        Value('\n'), imported_reason, NullIf('historical__unresolved_note', Value(''), output_field=TextField()),
        function='CONCAT_WS', output_field=TextField(),
    )
    historical = Case(When(origin_kind='historical', then=NullIf(imported_summary, Value(''), output_field=TextField())))
    return result_value(
        closure.annotate(summary=accepted).values('summary'),
        revision.annotate(summary=current).values('summary'),
        historical,
    )


def suspension_count():
    counts = Suspension.objects.filter(expertise_id=OuterRef('pk')).order_by().values('expertise_id').annotate(total=Count('pk'))
    return Coalesce(Subquery(counts.values('total')[:1]), Value(0))


def deadline(kind):
    events = DeadlineEvent.objects.filter(expertise_id=OuterRef('pk'), kind=kind).order_by('-recorded_on', '-created_at', '-id')
    return Subquery(events.values('due_on')[:1])


COLUMNS = {
    'registration_number': Column('text', F('registration_number')),
    'historical_number': Column('text', F('historical_number')),
    'origin_kind': Column('text', F('origin_kind')),
    'material': Column('text', F('material__title')),
    'is_demo': Column('boolean', F('material__is_demo')),
    'received_at': Column('date', F('receipt__received_at')),
    'department': Column('text', Concat('department__code', Value(' · '), 'department__name')),
    'specialty': Column('text', Case(When(specialty__isnull=False, then=Concat('specialty__code', Value(' · '), 'specialty__name')))),
    'executors': Column('people', executors),
    'appointment_nature': Column('text', F('appointment_nature')),
    'is_commission': Column('boolean', F('is_commission')),
    'complex_group': Column('text', F('complex_group__title')),
    'state': Column('text', F('state')),
    'issued_on': Column('date', F('_registry_issued_on')),
    'calendar_days': Column('number', F('_calendar_days')),
    'category_code': Column('text', F('category_code')),
    'authority_type': Column('text', lambda: case_fact('authority_type', live_field='authority_type__name')),
    'authority_name': Column('text', lambda: case_fact('authority_name', default=F('receipt__sender_name'))),
    'official': Column('text', lambda: case_fact('official')),
    'contact': Column('text', lambda: case_fact('contact')),
    'case_number': Column('text', F('case_details__case_number')),
    'case_description': Column('text', lambda: case_fact('case_description')),
    'basis_text': Column('text', lambda: case_fact('basis_text')),
    'inventory': Column('text', lambda: case_fact('inventory')),
    'ended_on': Column('date', F('_work_end')),
    'result_kind': Column('text', lambda: result_fact('kind', 'result_kind')),
    'complexity_level': Column('number', lambda: result_fact('complexity_level')),
    'questions': Column('number', lambda: result_fact('questions')),
    'categorical': Column('number', lambda: result_fact('categorical')),
    'probable': Column('number', lambda: result_fact('probable')),
    'unresolved': Column('number', lambda: result_fact('unresolved')),
    'unresolved_reason': Column('text', unresolved_reason),
    'amount': Column('number', lambda: history('amount')),
    'suspension_count': Column('number', suspension_count),
    'initial_due_on': Column('date', lambda: deadline('initial')),
    'requested_due_on': Column('date', lambda: deadline('request')),
    'agreed_due_on': Column('date', lambda: deadline('agreement')),
    'delay_reason': Column('text', F('timing__primary_reason__name')),
    'notification_sent': Column('boolean', F('timing__notification_sent')),
    'notification_on': Column('date', F('timing__notification_on')),
    'extension_requested': Column('boolean', F('timing__extension_requested')),
    'request_on': Column('date', F('timing__request_on')),
    'deadline_breached': Column('boolean', F('timing__deadline_breached')),
}

LEGACY_SORT_FIELDS = {
    'department': ('department__code', 'specialty__code'),
    'composition': ('appointment_nature', 'is_commission', 'complex_group'),
}
STATE_LABELS = {
    'in_progress': 'В производстве', 'suspended': 'Приостановлена',
    'completed': 'Завершена', 'without_execution': 'Без исполнения',
}
NATURE_LABELS = {'primary': 'Первичная', 'repeated': 'Повторная', 'additional': 'Дополнительная'}


def annotated_issuance(queryset, user, scopes):
    scope = scopes.get('issue.view')
    if scope and scope.rules:
        allowed = expertise_scope_queryset(user, 'issue.view', scopes).filter(pk=OuterRef('pk'))
        visible = Exists(allowed)
    else:
        visible = Value(False)
    return queryset.annotate(
        _registry_issue_visible=visible,
        _registry_issued_on=Case(
            When(_registry_issue_visible=True, then=Coalesce(
                'material__issue_package__issuance__issued_on', history('issued_on'), output_field=DateField(),
            )),
            output_field=DateField(),
        ),
    )


def alias(key):
    return f'_registry_cell_{key}'


def needed_columns(queryset, keys, user, scopes):
    if 'calendar_days' in keys and '_calendar_days' not in queryset.query.annotations:
        queryset = with_calendar_days(queryset)
    if 'ended_on' in keys and '_work_end' not in queryset.query.annotations:
        queryset = with_work_end(queryset)
    if 'issued_on' in keys and '_registry_issued_on' not in queryset.query.annotations:
        queryset = annotated_issuance(queryset, user, scopes)
    annotations = {}
    for key in keys:
        if alias(key) in queryset.query.annotations:
            continue
        expression = COLUMNS[key].expression
        annotations[alias(key)] = expression() if callable(expression) else expression
    return queryset.annotate(**annotations)


def selected_fields(params):
    raw = params.get('fields')
    if raw is None:
        return None
    fields = tuple(dict.fromkeys(raw.split(','))) if raw else ()
    if len(raw) > 2500 or any(key not in COLUMNS for key in fields):
        raise serializers.ValidationError({'fields': 'Запрошена неизвестная колонка реестра.'})
    return fields


def registry_contains(field, value):
    return IContains(Collate(field, 'pg_c_utf8'), Collate(Value(value), 'pg_c_utf8'))


def column_filters(queryset, params, user, scopes):
    form = serializers.Serializer(data=params)
    lookups = {}
    for key, column in COLUMNS.items():
        name = f'f_{key}'
        if column.kind == 'text':
            fields = ((name, serializers.CharField(required=False, max_length=500), 'icontains'),)
        elif column.kind == 'boolean':
            if params.get(name) == 'unknown':
                fields = ((name, serializers.ChoiceField(choices=('unknown',), required=False), 'isnull'),)
            else:
                fields = ((name, serializers.BooleanField(required=False), 'exact'),)
        elif column.kind == 'date' and key != 'issued_on':
            fields = (
                (f'{name}_from', serializers.DateField(required=False), 'gte'),
                (f'{name}_to', serializers.DateField(required=False), 'lte'),
            )
        elif column.kind == 'number':
            number = serializers.DecimalField if key == 'amount' else serializers.IntegerField
            options = {'max_digits': 18, 'decimal_places': 2} if key == 'amount' else {'max_value': 2147483647}
            fields = tuple((f'{name}_{bound}', number(required=False, min_value=0, **options), lookup)
                           for bound, lookup in (('min', 'gte'), ('max', 'lte')))
        else:
            fields = ()
        for parameter, field, lookup in fields:
            if parameter in params:
                form.fields[parameter] = field
                lookups[parameter] = (key, lookup)
    form.is_valid(raise_exception=True)
    keys = {key for key, _ in lookups.values()}
    queryset = needed_columns(queryset, keys, user, scopes)
    bounds = {}
    for parameter, value in form.validated_data.items():
        key, lookup = lookups[parameter]
        if lookup == 'icontains':
            queryset = queryset.filter(registry_contains(alias(key), value))
            continue
        if lookup in ('gte', 'lte'):
            bounds.setdefault(key, {})[lookup] = (parameter, value)
        queryset = queryset.filter(**{f'{alias(key)}__{lookup}': True if lookup == 'isnull' else value})
    for limits in bounds.values():
        if 'gte' in limits and 'lte' in limits and limits['gte'][1] > limits['lte'][1]:
            raise serializers.ValidationError({limits['lte'][0]: 'Верхняя граница меньше нижней.'})
    return queryset


def projected_rows(queryset, fields, params, user, scopes):
    ordering = ordering_key(params, COLUMNS.keys() | LEGACY_SORT_FIELDS.keys())
    key = ordering.removeprefix('-')
    sort_fields = LEGACY_SORT_FIELDS.get(key, (key,) if key else ())
    keys = set(fields) | {field for field in sort_fields if field in COLUMNS}
    queryset = needed_columns(queryset, keys, user, scopes)
    source_fields = {field if field not in COLUMNS else alias(field) for field in sort_fields}
    rows = queryset.values('id', *(alias(field) for field in fields), *source_fields.difference(alias(field) for field in fields))

    def sort_value(row, field):
        value = row[field if field not in COLUMNS else alias(field)]
        if field == 'state':
            return STATE_LABELS.get(value, value)
        if field == 'appointment_nature':
            return NATURE_LABELS.get(value, value)
        return value

    def sort_key(row):
        values = tuple(sort_value(row, field) for field in sort_fields)
        return values[0] if len(values) == 1 else values

    sorted_rows = ordered_rows(rows, ordering, {key: sort_key})
    def cell_value(row, field):
        value = row[alias(field)]
        return str(value) if field == 'amount' and value is not None else value

    return [{'id': row['id'], **{field: cell_value(row, field) for field in fields}} for row in sorted_rows]
