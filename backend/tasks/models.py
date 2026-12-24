import uuid
from datetime import datetime

from django.conf import settings
from django.db import models, transaction

from projects.models import project_id_no


class Milestone(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        related_name='milestones',
    )
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True, default='')
    due_date = models.DateField()
    is_completed = models.BooleanField(default=False)
    client_approved = models.BooleanField(default=False)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = 'tasks_milestone'
        ordering = ['due_date']

    def __str__(self):
        return f'{self.title} ({self.project_id})'


class Task(models.Model):
    class Priority(models.TextChoices):
        LOW = 'Low'
        MEDIUM = 'Medium'
        HIGH = 'High'
        CRITICAL = 'Critical'

    class Status(models.TextChoices):
        TODO = 'To Do'
        IN_PROGRESS = 'In Progress'
        BLOCKED = 'Blocked'
        IN_REVIEW = 'In Review'
        REVIEW = 'Review'  # legacy/alias accepted; normalized to In Review in API
        COMPLETED = 'Completed'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task_code = models.CharField(max_length=45, unique=True, blank=True, default='')
    project = models.ForeignKey(
        'projects.Project',
        on_delete=models.CASCADE,
        related_name='tasks',
    )
    milestone = models.ForeignKey(
        Milestone,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='tasks',
    )
    department = models.ForeignKey(
        'accounts.Department',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='tasks',
    )
    parent_task = models.ForeignKey(
        'self',
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='subtasks',
    )
    assignee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='tasks_assigned',
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='tasks_created',
    )
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True, default='')
    # Execution checklist: [{"text": "…", "done": bool}, …] — written through
    # PATCH /api/tasks/<id>/ and rendered on Task Details.
    checklist = models.JSONField(default=list, blank=True)
    priority = models.CharField(max_length=20, choices=Priority.choices, default=Priority.MEDIUM)
    status = models.CharField(max_length=25, choices=Status.choices, default=Status.TODO)
    # Live progress % reported by the task holder (0-100). Stored in DB; never
    # derived from mock data. Updated via PATCH /api/tasks/<id>/progress/.
    progress_pct = models.PositiveSmallIntegerField(default=0)
    blocker_reason = models.TextField(null=True, blank=True)
    estimated_hours = models.DecimalField(max_digits=6, decimal_places=2, default=0.00)
    actual_hours = models.DecimalField(max_digits=6, decimal_places=2, default=0.00)
    due_date = models.DateField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'tasks_task'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['status']),
            models.Index(fields=['priority']),
            models.Index(fields=['assignee', 'status']),
        ]

    def save(self, *args, **kwargs):
        """Auto-generate the standard business ID:
        AZ-TSK-<PROJ_ID_NO>-<TSK_ID_NO>-<YYYYMMDD>

        TSK_ID_NO is the 3-digit sequence of this task within its project.
        The project's task rows are locked (SELECT ... FOR UPDATE) inside a
        transaction so two concurrent creates in the same project cannot mint
        the same sequence number.
        """
        if self.task_code:
            super().save(*args, **kwargs)
            return

        with transaction.atomic():
            max_seq = 0
            codes = (
                Task.objects.select_for_update()
                .filter(project_id=self.project_id)
                .values_list('task_code', flat=True)
            )
            for code in codes:
                parts = (code or '').split('-')
                # AZ-TSK-<PROJ>-<SEQ>-<DATE> → index 3 is the task sequence
                if len(parts) >= 4 and parts[0].upper() == 'AZ' and parts[1].upper() == 'TSK' and parts[3].isdigit():
                    max_seq = max(max_seq, int(parts[3]))
            proj_no = project_id_no(self.project.project_code if self.project_id else '')
            today = datetime.now().strftime('%Y%m%d')
            self.task_code = f'AZ-TSK-{proj_no}-{max_seq + 1:03d}-{today}'
            if kwargs.get('update_fields') is not None:
                kwargs['update_fields'] = set(kwargs['update_fields']) | {'task_code'}
            super().save(*args, **kwargs)

    def __str__(self):
        return f'{self.task_code} {self.title} [{self.status}]'


class TaskComment(models.Model):
    """Working comments section on Task Details — GET/POST /api/tasks/<id>/comments/."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(
        Task,
        on_delete=models.CASCADE,
        related_name='comments',
    )
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='task_comments',
    )
    body = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'tasks_taskcomment'
        ordering = ['created_at']

    def __str__(self):
        return f'Comment on {self.task_id} by {self.author_id}'


class TaskCompletionReport(models.Model):
    """Mandatory completion report: a task can only be marked Completed once
    the assignee submits a report with a valid 7-40 char Git commit id and
    at least a text summary or a file attachment (or both)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(
        Task,
        on_delete=models.CASCADE,
        related_name='completion_reports',
    )
    submitted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='task_completion_reports',
    )
    git_commit_id = models.CharField(max_length=40)
    # Clickable commit permalink (GitHub/GitLab/Azure DevOps …) — optional,
    # validated as an http(s) URL, shown on the Completion Report card.
    git_commit_url = models.CharField(max_length=500, null=True, blank=True)
    report_summary = models.TextField(blank=True, default='')
    report_file = models.FileField(upload_to='task_reports/%Y/%m/', null=True, blank=True)
    submitted_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'tasks_taskcompletionreport'
        ordering = ['-submitted_at']

    def __str__(self):
        return f'{self.task_id} @ {self.git_commit_id}'


class TaskActivity(models.Model):
    """DB-backed activity history for a task (status/progress/transfer/...)."""

    id = models.BigAutoField(primary_key=True)
    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name='activity_logs')
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='task_activity_logs',
    )
    action = models.CharField(max_length=80)
    details = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'tasks_taskactivity'
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.action} on {self.task_id}'


class TaskDependency(models.Model):
    """Self-referencing junction: task depends_on another task."""

    id = models.BigAutoField(primary_key=True)
    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name='dependencies')
    depends_on_task = models.ForeignKey(
        Task,
        on_delete=models.CASCADE,
        related_name='dependent_tasks',
    )

    class Meta:
        db_table = 'tasks_taskdependency'
        constraints = [
            models.UniqueConstraint(fields=['task', 'depends_on_task'], name='uniq_task_dependency'),
            models.CheckConstraint(
                check=~models.Q(task=models.F('depends_on_task')),
                name='task_cannot_depend_on_itself',
            ),
        ]

    def __str__(self):
        return f'{self.task_id} depends on {self.depends_on_task_id}'


class TaskAttachment(models.Model):
    """File uploaded against a task — GET/POST /api/task-attachments/?task=."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(
        Task,
        on_delete=models.CASCADE,
        related_name='attachments',
    )
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='uploaded_task_attachments',
    )
    file = models.FileField(upload_to='tasks/%Y/%m/')
    original_name = models.CharField(max_length=255)
    content_type = models.CharField(max_length=100, blank=True, default='')
    size_bytes = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'tasks_taskattachment'
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.original_name} -> {self.task_id}'


class MilestoneChangeRequest(models.Model):
    """Create/change request for a milestone or deliverable (approval-gated)."""

    class TargetType(models.TextChoices):
        MILESTONE = 'Milestone', 'Milestone'
        DELIVERABLE = 'Deliverable', 'Deliverable'

    class ActionType(models.TextChoices):
        CREATE = 'Create', 'Create'
        CHANGE = 'Change', 'Change'

    class Status(models.TextChoices):
        PENDING = 'Pending', 'Pending'
        APPROVED = 'Approved', 'Approved'
        REJECTED = 'Rejected', 'Rejected'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey('projects.Project', on_delete=models.CASCADE, related_name='milestone_change_requests')
    target_type = models.CharField(max_length=20, choices=TargetType.choices)
    target_id = models.UUIDField(null=True, blank=True)
    action_type = models.CharField(max_length=15, choices=ActionType.choices)
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='milestone_change_requests')
    proposed_title = models.CharField(max_length=200)
    proposed_description = models.TextField(null=True, blank=True)
    proposed_due_date = models.DateField(null=True, blank=True)
    justification = models.TextField()
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)
    reviewed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='reviewed_milestone_change_requests')
    review_note = models.TextField(null=True, blank=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'tasks_milestonechangerequest'
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.action_type} {self.target_type} [{self.status}]'

