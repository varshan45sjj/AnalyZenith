from django.contrib import admin

from .models import SavedReport


@admin.register(SavedReport)
class SavedReportAdmin(admin.ModelAdmin):
    list_display = ('report_type', 'project', 'generated_by', 'is_client_visible', 'created_at')
    list_filter = ('report_type', 'is_client_visible', 'created_at')
    search_fields = ('report_type', 'project__name', 'generated_by__full_name')
    autocomplete_fields = ('project', 'generated_by')
    ordering = ('-created_at',)
