from django.contrib import admin

from .models import Milestone, Task, TaskDependency


class SubtaskInline(admin.TabularInline):
    model = Task
    fk_name = 'parent_task'
    extra = 0
    autocomplete_fields = ('assignee',)
    readonly_fields = ('created_at',)


class TaskDependencyInline(admin.TabularInline):
    model = TaskDependency
    fk_name = 'task'
    extra = 1
    autocomplete_fields = ('depends_on_task',)


@admin.register(Milestone)
class MilestoneAdmin(admin.ModelAdmin):
    list_display = ('title', 'project', 'due_date', 'is_completed', 'client_approved', 'completed_at')
    list_filter = ('is_completed', 'client_approved', 'due_date')
    search_fields = ('title', 'project__name', 'project__project_code')
    autocomplete_fields = ('project',)
    ordering = ('due_date',)


@admin.register(Task)
class TaskAdmin(admin.ModelAdmin):
    list_display = (
        'title', 'project', 'status', 'priority',
        'assignee', 'department', 'milestone', 'due_date',
        'estimated_hours', 'actual_hours',
    )
    list_filter = ('status', 'priority', 'project', 'due_date')
    search_fields = ('title', 'description', 'assignee__full_name', 'project__name')
    autocomplete_fields = ('project', 'milestone', 'department', 'parent_task', 'assignee', 'created_by')
    readonly_fields = ('created_at',)
    ordering = ('-created_at',)
    inlines = (SubtaskInline, TaskDependencyInline)
    date_hierarchy = 'due_date'


@admin.register(TaskDependency)
class TaskDependencyAdmin(admin.ModelAdmin):
    list_display = ('task', 'depends_on_task')
    search_fields = ('task__title', 'depends_on_task__title')
    autocomplete_fields = ('task', 'depends_on_task')
