import uuid

from django.conf import settings
from django.db import models


class Budget(models.Model):
    """Project baseline budget with contingency and running spend."""

    class Status(models.TextChoices):
        DRAFT = 'Draft'
        APPROVED = 'Approved'
        EXCEEDED = 'Exceeded'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        related_name='budgets',
    )
    total_amount = models.DecimalField(max_digits=14, decimal_places=2)
    contingency_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)
    spent_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)
    currency = models.CharField(max_length=10, default='INR')
    status = models.CharField(max_length=30, choices=Status.choices, default=Status.DRAFT)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='budgets_approved',
    )
    approved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = 'finance_budget'

    def __str__(self):
        return f'Budget {self.project_id} ({self.currency} {self.total_amount})'


class DepartmentAllocation(models.Model):
    """Per-department slice of a budget. UNIQUE (budget, department)."""

    id = models.BigAutoField(primary_key=True)
    budget = models.ForeignKey(Budget, on_delete=models.CASCADE, related_name='department_allocations')
    department = models.ForeignKey(
        'accounts.Department',
        on_delete=models.CASCADE,
        related_name='budget_allocations',
    )
    allocated_amount = models.DecimalField(max_digits=14, decimal_places=2)
    spent_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0.00)

    class Meta:
        db_table = 'finance_departmentallocation'
        constraints = [
            models.UniqueConstraint(fields=['budget', 'department'], name='uniq_budget_department'),
        ]

    def __str__(self):
        return f'{self.budget_id} / {self.department_id}: {self.allocated_amount}'


class Expense(models.Model):
    class Category(models.TextChoices):
        PAYROLL = 'Payroll'
        INFRASTRUCTURE = 'Infrastructure'
        SOFTWARE_LICENSE = 'Software License'
        OTHER = 'Other'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    budget = models.ForeignKey(Budget, on_delete=models.CASCADE, related_name='expenses')
    department = models.ForeignKey(
        'accounts.Department',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='expenses',
    )
    logged_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='expenses_logged',
    )
    category = models.CharField(max_length=50, choices=Category.choices)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    currency = models.CharField(max_length=10, default='INR')
    description = models.TextField(blank=True, default='')
    receipt_blob_url = models.CharField(max_length=500, null=True, blank=True)
    incurred_date = models.DateField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'finance_expense'
        ordering = ['-incurred_date']
        indexes = [
            models.Index(fields=['category']),
        ]

    def __str__(self):
        return f'{self.category}: {self.amount}'


class ExtraFundsRequest(models.Model):
    class Status(models.TextChoices):
        PENDING = 'Pending'
        APPROVED = 'Approved'
        REJECTED = 'Rejected'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    budget = models.ForeignKey(Budget, on_delete=models.CASCADE, related_name='extra_funds_requests')
    department = models.ForeignKey(
        'accounts.Department',
        on_delete=models.CASCADE,
        related_name='extra_funds_requests',
    )
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='extra_funds_requested',
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='extra_funds_reviewed',
    )
    requested_amount = models.DecimalField(max_digits=12, decimal_places=2)
    currency = models.CharField(max_length=10, default='INR')
    justification = models.TextField()
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)
    review_note = models.TextField(null=True, blank=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'finance_extrafundsrequest'
        ordering = ['-created_at']

    def __str__(self):
        return f'Extra funds {self.requested_amount} [{self.status}]'


class CostHistory(models.Model):
    """Unified timestamped cost/approval ledger."""

    class EventType(models.TextChoices):
        BUDGET_CREATED = 'Budget Created', 'Budget Created'
        BUDGET_APPROVED = 'Budget Approved', 'Budget Approved'
        EXPENSE_LOGGED = 'Expense Logged', 'Expense Logged'
        EXTRA_FUNDS_REQUESTED = 'Extra Funds Requested', 'Extra Funds Requested'
        EXTRA_FUNDS_APPROVED = 'Extra Funds Approved', 'Extra Funds Approved'
        EXTRA_FUNDS_REJECTED = 'Extra Funds Rejected', 'Extra Funds Rejected'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        related_name='cost_history',
    )
    budget = models.ForeignKey(
        Budget,
        on_delete=models.CASCADE,
        related_name='cost_history',
    )
    department = models.ForeignKey(
        'accounts.Department',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='cost_history',
    )
    event_type = models.CharField(max_length=30, choices=EventType.choices)
    reference_id = models.CharField(max_length=64)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    currency = models.CharField(max_length=10, default='INR')
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='cost_history_actions',
    )
    notes = models.TextField(null=True, blank=True)
    recorded_at = models.DateTimeField()

    class Meta:
        db_table = 'finance_costhistory'
        ordering = ['-recorded_at']

    def __str__(self):
        return f'{self.event_type} {self.amount} {self.currency}'
