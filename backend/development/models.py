import uuid

from django.conf import settings
from django.db import models


class DailyUpdate(models.Model):
    """Sprint/daily standup log authored by team members."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        related_name='daily_updates',
    )
    task = models.ForeignKey(
        'tasks.Task',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='daily_updates',
    )
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='daily_updates',
    )
    summary = models.TextField()
    hours_logged = models.DecimalField(max_digits=5, decimal_places=2)
    blockers = models.TextField(null=True, blank=True)
    log_date = models.DateField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'development_dailyupdate'
        ordering = ['-log_date', '-created_at']
        indexes = [
            models.Index(fields=['log_date']),
        ]

    def __str__(self):
        return f'Update {self.log_date} by {self.author_id}'
