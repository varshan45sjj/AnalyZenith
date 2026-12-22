from django.contrib import admin
from django.contrib.auth.admin import UserAdmin as BaseUserAdmin
from django.contrib.auth.forms import BaseUserCreationForm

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


class UserCreationForm(BaseUserCreationForm):
    """Admin "Add user" form for the custom User.

    BaseUserCreationForm (not UserCreationForm) supplies password1/password2
    and email autofocus without touching the non-existent `username` field —
    UserCreationForm validates `username` and would 500 here.
    """

    class Meta:
        model = User
        fields = ('email', 'employee_code', 'full_name', 'designation',
                  'role', 'department')


@admin.register(User)
class UserAdmin(BaseUserAdmin):
    # BaseUserAdmin's fieldsets/add_fieldsets reference username, first_name,
    # last_name and date_joined — none exist on accounts.User (email is the
    # USERNAME_FIELD), so inheriting them 500s every add/change form with
    # "FieldError: Unknown field(s) ... specified for User". Declared here.
    add_form = UserCreationForm
    list_display = (
        'employee_code', 'full_name', 'email', 'role',
        'department', 'designation', 'is_active', 'is_staff', 'last_seen_at',
    )
    list_filter = ('is_active', 'is_staff', 'is_superuser', 'role', 'department', 'created_at')
    search_fields = ('employee_code', 'full_name', 'email', 'designation')
    ordering = ('full_name',)
    autocomplete_fields = ('role', 'department')
    filter_horizontal = ('groups', 'user_permissions')
    readonly_fields = ('performance_pct', 'workload_pct', 'created_at')
    fieldsets = (
        (None, {'fields': ('email', 'password')}),
        ('Personal info', {'fields': ('full_name', 'designation', 'avatar_blob_path')}),
        ('HR Profile', {'fields': ('employee_code', 'role', 'department', 'availability')}),
        ('Activity', {'fields': ('last_seen_at', 'performance_pct', 'workload_pct')}),
        ('Permissions', {
            'fields': ('is_active', 'is_staff', 'is_superuser', 'groups', 'user_permissions'),
        }),
        ('Important dates', {'fields': ('last_login', 'created_at')}),
    )
    add_fieldsets = (
        (None, {'fields': ('email', 'password1', 'password2')}),
        ('HR Profile', {
            'fields': ('employee_code', 'full_name', 'designation', 'role', 'department'),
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
