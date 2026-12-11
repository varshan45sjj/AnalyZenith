from django.contrib import admin

from .models import Deployment


@admin.register(Deployment)
class DeploymentAdmin(admin.ModelAdmin):
    list_display = (
        'version', 'project', 'environment', 'status',
        'deployed_by', 'approved_by', 'deployed_at',
    )
    list_filter = ('environment', 'status', 'deployed_at')
    search_fields = ('version', 'project__name', 'project__project_code')
    autocomplete_fields = ('project', 'deployed_by', 'approved_by')
    ordering = ('-deployed_at',)
    readonly_fields = ('deployed_at',)
