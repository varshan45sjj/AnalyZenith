from django.contrib import admin

from .models import ResourceAllocation


@admin.register(ResourceAllocation)
class ResourceAllocationAdmin(admin.ModelAdmin):
    list_display = (
        'project', 'user', 'department', 'project_role',
        'workload_pct', 'allocated_from', 'allocated_to', 'is_active',
    )
    list_filter = ('is_active', 'department', 'project')
    search_fields = ('user__full_name', 'user__employee_code', 'project__name', 'project_role')
    autocomplete_fields = ('project', 'user', 'department')
    ordering = ('-allocated_from',)


