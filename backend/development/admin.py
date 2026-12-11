from django.contrib import admin

from .models import DailyUpdate


@admin.register(DailyUpdate)
class DailyUpdateAdmin(admin.ModelAdmin):
    list_display = ('log_date', 'project', 'task', 'author', 'hours_logged', 'created_at')
    list_filter = ('log_date', 'project')
    search_fields = ('summary', 'blockers', 'author__full_name', 'project__name')
    autocomplete_fields = ('project', 'task', 'author')
    ordering = ('-log_date', '-created_at')
    readonly_fields = ('created_at',)
