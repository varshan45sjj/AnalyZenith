from django.contrib import admin

from .models import Budget, DepartmentAllocation, Expense, ExtraFundsRequest


class DepartmentAllocationInline(admin.TabularInline):
    model = DepartmentAllocation
    extra = 1
    autocomplete_fields = ('department',)


class ExpenseInline(admin.TabularInline):
    model = Expense
    extra = 0
    readonly_fields = ('created_at',)
    autocomplete_fields = ('department', 'logged_by')


@admin.register(Budget)
class BudgetAdmin(admin.ModelAdmin):
    list_display = (
        'project', 'total_amount', 'contingency_amount', 'spent_amount',
        'remaining', 'currency', 'status', 'approved_by',
    )
    list_filter = ('status', 'currency')
    search_fields = ('project__name', 'project__project_code')
    autocomplete_fields = ('project', 'approved_by')
    ordering = ('-approved_at',)
    inlines = (DepartmentAllocationInline, ExpenseInline)
    readonly_fields = ('approved_at',)

    @admin.display(description='Remaining')
    def remaining(self, obj):
        return obj.total_amount + obj.contingency_amount - obj.spent_amount


@admin.register(DepartmentAllocation)
class DepartmentAllocationAdmin(admin.ModelAdmin):
    list_display = ('budget', 'department', 'allocated_amount', 'spent_amount')
    list_filter = ('department',)
    search_fields = ('budget__project__name', 'department__name')
    autocomplete_fields = ('budget', 'department')


@admin.register(Expense)
class ExpenseAdmin(admin.ModelAdmin):
    list_display = ('incurred_date', 'category', 'amount', 'budget', 'department', 'logged_by')
    list_filter = ('category', 'incurred_date')
    search_fields = ('description', 'budget__project__name', 'department__name')
    autocomplete_fields = ('budget', 'department', 'logged_by')
    ordering = ('-incurred_date',)


@admin.register(ExtraFundsRequest)
class ExtraFundsRequestAdmin(admin.ModelAdmin):
    list_display = (
        'created_at', 'requested_amount', 'status',
        'department', 'requested_by', 'reviewed_by',
    )
    list_filter = ('status', 'created_at')
    search_fields = ('justification', 'budget__project__name')
    autocomplete_fields = ('budget', 'department', 'requested_by', 'reviewed_by')
    ordering = ('-created_at',)
