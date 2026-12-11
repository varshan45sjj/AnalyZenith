import uuid

from django.conf import settings
from django.db import models


class SavedReport(models.Model):
    class ReportType(models.TextChoices):
        EXECUTIVE_SUMMARY = 'Executive Summary'
        BUDGET_VARIANCE = 'Budget Variance'
        QA_METRICS = 'QA Metrics'
        CLOSURE_REPORT = 'Closure Report'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='saved_reports',
    )
    generated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='saved_reports',
    )
    report_type = models.CharField(max_length=50, choices=ReportType.choices)
    file_blob_url = models.CharField(max_length=500)
    is_client_visible = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'reports_savedreport'
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.report_type} ({self.project_id})'
