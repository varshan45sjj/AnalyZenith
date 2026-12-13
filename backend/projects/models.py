import uuid
from datetime import datetime

from django.conf import settings
from django.db import models, transaction


def project_id_no(project_code):
    """Numeric segment of a project code: 'AZ-Proj-004-20261207' → '004'.

    Legacy codes such as 'AZ-101' fall back to their digit run so task codes
    generated before a project is renumbered stay well-formed.
    """
    if not project_code:
        return '000'
    parts = project_code.split('-')
    if len(parts) >= 3 and parts[0].lower() == 'az' and parts[1].lower() == 'proj' and parts[2].isdigit():
        return parts[2].zfill(3)
    digits = ''.join(ch for ch in project_code if ch.isdigit())
    return digits.zfill(3) if digits else '000'


class Project(models.Model):
    """Core project record — client & manager both reference accounts_user."""

    class Methodology(models.TextChoices):
        AGILE = 'Agile'
        SCRUM = 'Scrum'
        KANBAN = 'Kanban'
        WATERFALL = 'Waterfall'
        LEAN = 'Lean'
        DEVOPS = 'DevOps'

    class Status(models.TextChoices):
        INITIATION = 'Initiation'
        BUDGETED = 'Budgeted'
        ACTIVE_DEV = 'Active Development'
        TESTING_QA = 'Testing & QA'
        DEPLOYED = 'Deployed & Monitoring'
        CLOSED = 'Closed'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project_code = models.CharField(max_length=30, unique=True, blank=True, default='')
    name = models.CharField(max_length=200)
    description = models.TextField(blank=True, default='')
    objectives = models.TextField(blank=True, default='')
    requirements_doc_blob = models.CharField(max_length=500, null=True, blank=True)
    methodology = models.CharField(max_length=30, choices=Methodology.choices)
    status = models.CharField(max_length=30, choices=Status.choices, default=Status.INITIATION)
    client = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='projects_as_client',
    )
    manager = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='projects_managed',
    )
    start_date = models.DateField()
    target_end_date = models.DateField()
    actual_end_date = models.DateField(null=True, blank=True)
    # (completed_tasks / total_tasks) * 100 — kept in sync by the Task
    # post_save/post_delete signals in tasks/signals.py.
    completion_percentage = models.FloatField(default=0.0)
    # Stored "Departments Involved": distinct allocation departments merged
    # with the explicit project<->department links (allocation rows first).
    # Kept in sync by the post_save/post_delete receivers in
    # projects/signals.py — the serializer reads this column directly.
    departments_involved = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'projects_project'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['status']),
        ]

    def save(self, *args, **kwargs):
        """Auto-generate the standard business ID: AZ-Proj-<NNN>-<YYYYMMDD>.

        The sequence is the max existing AZ-Proj sequence + 1. Rows are locked
        with SELECT ... FOR UPDATE inside a transaction so concurrent creates
        cannot mint the same code (MySQL InnoDB serializes on the lock).
        """
        if self.project_code:
            super().save(*args, **kwargs)
            return

        with transaction.atomic():
            max_seq = 0
            codes = (
                Project.objects.select_for_update()
                .filter(project_code__startswith='AZ-Proj-')
                .values_list('project_code', flat=True)
            )
            for code in codes:
                parts = (code or '').split('-')
                if len(parts) >= 3 and parts[2].isdigit():
                    max_seq = max(max_seq, int(parts[2]))
            today = datetime.now().strftime('%Y%m%d')
            self.project_code = f'AZ-Proj-{max_seq + 1:03d}-{today}'
            if kwargs.get('update_fields') is not None:
                kwargs['update_fields'] = set(kwargs['update_fields']) | {'project_code'}
            super().save(*args, **kwargs)

    def __str__(self):
        return f'{self.project_code} — {self.name}'


class ProjectDepartment(models.Model):
    """Junction: Project <-> Department (M:N)."""

    id = models.BigAutoField(primary_key=True)
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='project_departments')
    department = models.ForeignKey(
        'accounts.Department',
        on_delete=models.CASCADE,
        related_name='project_assignments',
    )
    assigned_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'projects_projectdepartment'
        constraints = [
            models.UniqueConstraint(fields=['project', 'department'], name='uniq_project_department'),
        ]

    def __str__(self):
        return f'{self.project_id} <-> {self.department_id}'


class ProjectDocument(models.Model):
    class DocType(models.TextChoices):
        REQUIREMENT = 'Requirement'
        ARCHITECTURE = 'Architecture'
        CONTRACT = 'Contract'
        CLOSURE_REPORT = 'Closure Report'
        DELIVERABLE = 'Deliverable'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='documents')
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='uploaded_project_documents',
    )
    title = models.CharField(max_length=200)
    doc_type = models.CharField(max_length=50, choices=DocType.choices)
    blob_url = models.CharField(max_length=500)
    is_client_visible = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'projects_projectdocument'
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.title} [{self.doc_type}]'
