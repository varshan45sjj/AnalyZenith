from django.contrib import admin

from .models import BugReport, TestCase


class BugReportInline(admin.TabularInline):
    model = BugReport
    fk_name = 'test_case'
    extra = 0
    autocomplete_fields = ('assignee',)
    readonly_fields = ('created_at',)


@admin.register(TestCase)
class TestCaseAdmin(admin.ModelAdmin):
    list_display = ('title', 'project', 'task', 'execution_status', 'created_by')
    list_filter = ('execution_status', 'project')
    search_fields = ('title', 'steps', 'expected_result', 'project__name')
    autocomplete_fields = ('project', 'task', 'created_by')
    inlines = (BugReportInline,)


@admin.register(BugReport)
class BugReportAdmin(admin.ModelAdmin):
    list_display = (
        'title', 'project', 'severity', 'status',
        'reporter', 'assignee', 'test_case', 'created_at',
    )
    list_filter = ('severity', 'status', 'project', 'created_at')
    search_fields = ('title', 'description', 'reporter__full_name', 'assignee__full_name')
    autocomplete_fields = ('project', 'test_case', 'reporter', 'assignee')
    ordering = ('-created_at',)
    readonly_fields = ('created_at',)
