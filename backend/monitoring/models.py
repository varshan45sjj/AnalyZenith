import uuid

from django.conf import settings
from django.db import models


class Incident(models.Model):
    class Severity(models.TextChoices):
        SEV1 = 'SEV1'
        SEV2 = 'SEV2'
        SEV3 = 'SEV3'
        SEV4 = 'SEV4'

    class Status(models.TextChoices):
        INVESTIGATING = 'Investigating'
        MITIGATED = 'Mitigated'
        RESOLVED = 'Resolved'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        related_name='incidents',
    )
    deployment = models.ForeignKey(
        'deployments.Deployment',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='incidents',
    )
    reported_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='incidents_reported',
    )
    title = models.CharField(max_length=200)
    severity = models.CharField(max_length=20, choices=Severity.choices, default=Severity.SEV3)
    uptime_impact_mins = models.IntegerField(default=0)
    root_cause = models.TextField(null=True, blank=True)
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.INVESTIGATING,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'monitoring_incident'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['severity', 'status']),
        ]

    def __str__(self):
        return f'{self.title} [{self.severity}/{self.status}]'
