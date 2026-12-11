from django.contrib import admin

from .models import Incident


@admin.register(Incident)
class IncidentAdmin(admin.ModelAdmin):
    list_display = (
        'title', 'project', 'severity', 'status',
        'uptime_impact_mins', 'deployment', 'reported_by', 'created_at',
    )
    list_filter = ('severity', 'status', 'project', 'created_at')
    search_fields = ('title', 'root_cause', 'project__name')
    autocomplete_fields = ('project', 'deployment', 'reported_by')
    ordering = ('-created_at',)
    readonly_fields = ('created_at',)
