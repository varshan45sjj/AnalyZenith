import uuid

from django.conf import settings
from django.db import models


class Deployment(models.Model):
    class Environment(models.TextChoices):
        DEV = 'Dev'
        STAGING = 'Staging'
        PRODUCTION = 'Production'

    class Status(models.TextChoices):
        PENDING_APPROVAL = 'Pending Approval'
        DEPLOYED = 'Deployed'
        ROLLED_BACK = 'Rolled Back'
        FAILED = 'Failed'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        related_name='deployments',
    )
    version = models.CharField(max_length=40)
    environment = models.CharField(max_length=20, choices=Environment.choices)
    checklist = models.JSONField(default=dict, blank=True)
    status = models.CharField(
        max_length=25,
        choices=Status.choices,
        default=Status.PENDING_APPROVAL,
    )
    deployed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='deployments_made',
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='deployments_approved',
    )
    deployed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = 'deployments_deployment'
        ordering = ['-deployed_at', '-id']
        indexes = [
            models.Index(fields=['environment', 'status']),
        ]

    def __str__(self):
        return f'{self.version} -> {self.environment} [{self.status}]'
