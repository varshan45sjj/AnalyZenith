from django.contrib import admin

from .models import Project, ProjectDepartment, ProjectDocument


class ProjectDepartmentInline(admin.TabularInline):
    model = ProjectDepartment
    extra = 1
    autocomplete_fields = ('department',)


class ProjectDocumentInline(admin.TabularInline):
    model = ProjectDocument
    extra = 0
    readonly_fields = ('created_at',)


@admin.register(Project)
class ProjectAdmin(admin.ModelAdmin):
    list_display = (
        'project_code', 'name', 'status', 'methodology',
        'manager', 'client', 'start_date', 'target_end_date',
    )
    list_filter = ('status', 'methodology', 'created_at')
    search_fields = ('project_code', 'name', 'description', 'manager__full_name', 'client__full_name')
    autocomplete_fields = ('client', 'manager')
    readonly_fields = ('created_at', 'updated_at')
    ordering = ('-created_at',)
    inlines = (ProjectDepartmentInline, ProjectDocumentInline)
    fieldsets = (
        ('Identity', {
            'fields': ('project_code', 'name', 'description', 'objectives'),
        }),
        ('Planning', {
            'fields': ('methodology', 'status', 'start_date', 'target_end_date', 'actual_end_date'),
        }),
        ('Ownership', {
            'fields': ('client', 'manager'),
        }),
        ('Artifacts', {
            'fields': ('requirements_doc_blob',),
        }),
        ('Timestamps', {
            'fields': ('created_at', 'updated_at'),
        }),
    )


@admin.register(ProjectDepartment)
class ProjectDepartmentAdmin(admin.ModelAdmin):
    list_display = ('project', 'department', 'assigned_at')
    list_filter = ('department', 'assigned_at')
    autocomplete_fields = ('project', 'department')
    ordering = ('-assigned_at',)


@admin.register(ProjectDocument)
class ProjectDocumentAdmin(admin.ModelAdmin):
    list_display = ('title', 'project', 'doc_type', 'uploaded_by', 'is_client_visible', 'created_at')
    list_filter = ('doc_type', 'is_client_visible', 'created_at')
    search_fields = ('title', 'project__name', 'project__project_code')
    autocomplete_fields = ('project', 'uploaded_by')
    ordering = ('-created_at',)
