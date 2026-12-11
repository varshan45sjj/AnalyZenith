import uuid

from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models


class ResourceAllocation(models.Model):
    """Staff allocation to a project with workload %. UNIQUE (project, user)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        related_name='resource_allocations',
    )
    user = models.ForeignKey(
        'accounts.User',
        on_delete=models.CASCADE,
        related_name='resource_allocations',
    )
    department = models.ForeignKey(
        'accounts.Department',
        on_delete=models.CASCADE,
        related_name='resource_allocations',
    )
    project_role = models.CharField(max_length=80)
    workload_pct = models.SmallIntegerField(
        validators=[MinValueValidator(0), MaxValueValidator(100)],
        help_text='0 to 100',
    )
    allocated_from = models.DateField()
    allocated_to = models.DateField()
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = 'resources_resourceallocation'
        constraints = [
            models.UniqueConstraint(fields=['project', 'user'], name='uniq_project_user_allocation'),
        ]
        indexes = [
            models.Index(fields=['is_active']),
        ]

    def __str__(self):
        return f'{self.user_id} @ {self.project_id} ({self.workload_pct}%)'
