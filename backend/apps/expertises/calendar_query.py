from django.db.models import Case, When, Value, DateField, IntegerField, Exists, Subquery, OuterRef, Func, F
from django.utils import timezone
from .models import ResultRevision, WorkClosure
from .production import OPEN_STATES


class CalendarDays(Func):
    # PostgreSQL date-date is integer days. Avoid Django's duration conversion.
    template="GREATEST((%(expressions)s) + 1, 0)"
    arg_joiner=" - "
    output_field=IntegerField()


def with_work_end(queryset):
    closure = WorkClosure.objects.filter(expertise_id=OuterRef('pk')).order_by('-number')
    revision = ResultRevision.objects.filter(expertise_id=OuterRef('pk')).order_by('-number')
    return queryset.annotate(_work_end=Case(
        When(state__in=OPEN_STATES, then=Value(None)),
        When(Exists(closure), then=Subquery(closure.values('ended_on')[:1])),
        When(Exists(revision), state='completed', then=Subquery(revision.values('completed_on')[:1])),
        When(origin_kind='historical', state='completed', then=F('historical__completed_on')),
        When(origin_kind='historical', state='without_execution', then=F('historical__return_decided_on')),
        output_field=DateField(),
    ))


def with_calendar_days(queryset):
    queryset = with_work_end(queryset)
    return queryset.annotate(
        _calendar_end=Case(
            When(state__in=OPEN_STATES, then=Value(timezone.localdate())),
            default=F('_work_end'), output_field=DateField(),
        ),
        _calendar_days=Case(
            When(_calendar_end__isnull=False, then=CalendarDays(F('_calendar_end'), F('receipt__received_at'))),
            output_field=IntegerField(),
        ),
    )


def filter_calendar_days(queryset, filters):
    bounds = {f'_calendar_days__{lookup}': filters[key]
              for key, lookup in (('calendar_days_min', 'gte'), ('calendar_days_max', 'lte')) if key in filters}
    return with_calendar_days(queryset).filter(**bounds) if bounds else queryset
