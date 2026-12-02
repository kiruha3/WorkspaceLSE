"""Registry filters shared by the paginated list and the complete export."""
from django.db.models import Q
from .calendar_query import filter_calendar_days
from .serializers import WorkFilters
from .registry_columns import annotated_issuance, column_filters, registry_contains


def filter_registry(queryset, params, user, scopes):
    form = WorkFilters(data=dict(params.items()))
    form.is_valid(raise_exception=True)
    filters = form.validated_data
    for field in ('department_id', 'specialty_id'):
        if field in filters:
            queryset = queryset.filter(**{field: filters[field]})
    if filters.get('employee_id'):
        employee_id = filters['employee_id']
        queryset = queryset.filter(
            Q(assignments__employee_id=employee_id, assignments__ended_at__isnull=True) |
            Q(origin_kind='historical', assignments__isnull=True, historical__participants__employee_id=employee_id)
        )
    if filters.get('received_from'):
        queryset = queryset.filter(receipt__received_at__gte=filters['received_from'])
    if filters.get('received_to'):
        queryset = queryset.filter(receipt__received_at__lte=filters['received_to'])
    if 'state' in filters:
        queryset = queryset.filter(state=filters['state'])
    queryset = filter_calendar_days(queryset, filters)
    if search := filters.get('search'):
        queryset = queryset.filter(registry_contains('registration_number', search) | registry_contains('material__title', search))
    issued = {f'_registry_issued_on__{lookup}': filters[key]
              for key, lookup in (('issued_from', 'gte'), ('issued_to', 'lte')) if key in filters}
    if 'issued_missing' in filters:
        issued['_registry_issued_on__isnull'] = filters['issued_missing']
    if issued:
        queryset = annotated_issuance(queryset, user, scopes).filter(_registry_issue_visible=True, **issued)
    if any(key.startswith('f_') for key in params):
        queryset = column_filters(queryset, params, user, scopes)
    return queryset.distinct()
