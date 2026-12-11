from django.contrib import admin
from django.contrib.auth.admin import UserAdmin as BaseUserAdmin

from .models import AuditLog, Department, Role, User


@admin.register(Role)
class RoleAdmin(admin.ModelAdmin):
    list_display = ('name', 'description', 'created_at')
    search_fields = ('name',)
    ordering = ('name',)


@admin.register(Department)
class DepartmentAdmin(admin.ModelAdmin):
    list_display = ('name', 'code', 'head', 'member_count', 'created_at')
    list_filter = ('created_at',)
    search_fields = ('name', 'code', 'head__full_name')
    autocomplete_fields = ('head',)
    ordering = ('name',)

    @admin.display(description='Members')
    def member_count(self, obj):
        return obj.members.count()


@admin.register(User)
class UserAdmin(BaseUserAdmin):
    list_display = (
        'employee_code', 'full_name', 'email', 'role',
        'department', 'designation', 'is_active', 'is_staff', 'last_seen_at',
    )
    list_filter = ('is_active', 'is_staff', 'is_superuser', 'role', 'department', 'created_at')
    search_fields = ('employee_code', 'full_name', 'email', 'designation')
    ordering = ('full_name',)
    autocomplete_fields = ('role', 'department')
    filter_horizontal = ('groups', 'user_permissions')
    fieldsets = BaseUserAdmin.fieldsets + (
        ('HR Profile', {
            'fields': ('employee_code', 'full_name', 'designation', 'avatar_blob_path'),
        }),
        ('RBAC', {
            'fields': ('role', 'department'),
        }),
        ('Activity', {
            'fields': ('last_seen_at',),
        }),
    )
    add_fieldsets = BaseUserAdmin.add_fieldsets + (
        ('HR Profile', {
            'fields': ('employee_code', 'full_name', 'role', 'department'),
        }),
    )


@admin.register(AuditLog)
class AuditLogAdmin(admin.ModelAdmin):
    list_display = ('created_at', 'actor', 'action', 'target_model', 'target_id', 'ip_address')
    list_filter = ('action', 'target_model', 'created_at')
    search_fields = ('action', 'target_model', 'target_id', 'actor__full_name')
    ordering = ('-created_at',)
    readonly_fields = ('actor', 'action', 'target_model', 'target_id', 'metadata', 'ip_address', 'created_at')

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False
