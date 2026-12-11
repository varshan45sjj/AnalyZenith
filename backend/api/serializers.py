"""Read-only serializers for the React frontend + writable create inputs."""
from decimal import Decimal

from django.db import transaction
from django.db.models import Sum
from rest_framework import serializers

from accounts.models import Attendance, AuditLog, ClientProfile, Department, Role, User
from deployments.models import Deployment
from development.models import DailyUpdate
from finance.models import Budget, CostHistory, DepartmentAllocation, Expense, ExtraFundsRequest
from monitoring.models import Incident
from notifications.models import Notification
from projects.models import Project, ProjectDepartment, ProjectDocument
from quality.models import BugReport, TestCase
from reports.models import SavedReport
from resources.models import ResourceAllocation
from tasks.models import (
    Milestone, MilestoneChangeRequest, Task, TaskAttachment, TaskComment, TaskCompletionReport, TaskDependency,
)


class RoleSerializer(serializers.ModelSerializer):
    class Meta:
        model = Role
        fields = ['id', 'name', 'permissions', 'description', 'created_at']


class UserBriefSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ['id', 'full_name', 'designation', 'email']


class UserSerializer(serializers.ModelSerializer):
    role_name = serializers.CharField(source='role.name', read_only=True)
    department = serializers.IntegerField(source='department_id', read_only=True)
    department_name = serializers.CharField(source='department.name', read_only=True, default=None)
    # Real workload/performance — annotated in UserViewSet.get_queryset so the
    # Team roster never needs a hardcoded performance figure.
    tasks_assigned = serializers.SerializerMethodField()
    tasks_completed = serializers.SerializerMethodField()
    performance_pct = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ['id', 'employee_code', 'email', 'full_name', 'designation', 'role_name',
                  'department', 'department_name', 'availability', 'is_active', 'is_staff',
                  'tasks_assigned', 'tasks_completed', 'performance_pct',
                  'last_seen_at', 'created_at']

    @staticmethod
    def _count(obj, attr):
        # getattr, not direct access: the annotation only exists on the
        # UserViewSet queryset (nested/other uses fall back to 0).
        val = getattr(obj, attr, 0)
        return val if isinstance(val, int) else 0

    def get_tasks_assigned(self, obj):
        return self._count(obj, 'assigned_count')

    def get_tasks_completed(self, obj):
        return self._count(obj, 'completed_count')

    def get_performance_pct(self, obj):
        assigned = self.get_tasks_assigned(obj)
        done = self.get_tasks_completed(obj)
        return round((done / assigned) * 100) if assigned else 0


class DepartmentSerializer(serializers.ModelSerializer):
    head_name = serializers.CharField(source='head.full_name', read_only=True, default=None)
    member_count = serializers.IntegerField(source='members.count', read_only=True)

    class Meta:
        model = Department
        fields = ['id', 'name', 'code', 'head_name', 'description', 'member_count', 'created_at']


class AuditLogSerializer(serializers.ModelSerializer):
    actor_name = serializers.CharField(source='actor.full_name', read_only=True, default=None)

    class Meta:
        model = AuditLog
        fields = ['id', 'actor_name', 'action', 'target_model', 'target_id',
                  'metadata', 'ip_address', 'created_at']


# ── Projects ──────────────────────────────────────────────────────────────
class ProjectListSerializer(serializers.ModelSerializer):
    # Business ID is auto-generated in Project.save() — never client-writable.
    project_code = serializers.CharField(read_only=True)
    manager_name = serializers.CharField(source='manager.full_name', read_only=True)
    client_name = serializers.CharField(source='client.full_name', read_only=True)
    client_email = serializers.CharField(source='client.email', read_only=True)
    # Reverse M:N (ProjectDepartment) can't traverse manager→child via source,
    # so DRF silently SkipField'd it — read the linked names explicitly.
    departments = serializers.SerializerMethodField()
    budget_total = serializers.SerializerMethodField()
    tasks_total = serializers.IntegerField(source='tasks.count', read_only=True)
    tasks_completed = serializers.SerializerMethodField()
    completion_percentage = serializers.FloatField(read_only=True)

    class Meta:
        model = Project
        fields = ['id', 'project_code', 'name', 'status', 'methodology', 'manager_name',
                  'client_name', 'client_email', 'departments', 'start_date', 'target_end_date',
                  'description', 'objectives', 'requirements_doc_blob',
                  'budget_total', 'tasks_total', 'tasks_completed', 'completion_percentage',
                  'created_at']

    def get_budget_total(self, obj):
        b = obj.budgets.first()
        return str(b.total_amount) if b else None

    def get_tasks_completed(self, obj):
        return obj.tasks.filter(status=Task.Status.COMPLETED).count()

    def get_departments(self, obj):
        return [pd.department.name for pd in obj.project_departments.all()]


class ProjectDocumentSerializer(serializers.ModelSerializer):
    uploaded_by_name = serializers.CharField(source='uploaded_by.full_name', read_only=True, default=None)
    # writable so POST /api/project-documents/ can attach the row to a project
    project = serializers.PrimaryKeyRelatedField(queryset=Project.objects.all())
    # optional: a document may be a stored file (blob_url filled in by the view)
    # or a plain link supplied by the caller.
    blob_url = serializers.CharField(max_length=500, required=False, allow_blank=True, default='')
    file_url = serializers.SerializerMethodField()

    class Meta:
        model = ProjectDocument
        fields = ['id', 'project', 'title', 'doc_type', 'blob_url', 'file_url', 'is_client_visible',
                  'uploaded_by_name', 'created_at']
        read_only_fields = ['id', 'uploaded_by_name', 'created_at']

    def get_file_url(self, obj):
        return obj.blob_url or None


# ── Finance ───────────────────────────────────────────────────────────────
class DepartmentAllocationSerializer(serializers.ModelSerializer):
    department_name = serializers.CharField(source='department.name', read_only=True)

    class Meta:
        model = DepartmentAllocation
        fields = ['id', 'department_name', 'allocated_amount', 'spent_amount']


class ExpenseSerializer(serializers.ModelSerializer):
    department_name = serializers.CharField(source='department.name', read_only=True, default=None)
    logged_by_name = serializers.CharField(source='logged_by.full_name', read_only=True, default=None)
    # writable so POST /api/expenses/ can attach the row to a project budget
    budget = serializers.PrimaryKeyRelatedField(queryset=Budget.objects.all())
    department = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), required=False, allow_null=True)

    class Meta:
        model = Expense
        fields = ['id', 'budget', 'category', 'amount', 'currency', 'description', 'department',
                  'department_name', 'logged_by_name', 'incurred_date', 'created_at']


class BudgetSerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    project_name = serializers.CharField(source='project.name', read_only=True)
    approved_by_name = serializers.CharField(source='approved_by.full_name', read_only=True, default=None)
    allocations = DepartmentAllocationSerializer(many=True, read_only=True)
    expenses = ExpenseSerializer(many=True, read_only=True)

    class Meta:
        model = Budget
        fields = ['id', 'project_code', 'project_name', 'total_amount', 'contingency_amount',
                  'spent_amount', 'currency', 'status', 'approved_by_name', 'approved_at',
                  'allocations', 'expenses']


class ExtraFundsRequestSerializer(serializers.ModelSerializer):
    department_name = serializers.CharField(source='department.name', read_only=True)
    requested_by_name = serializers.CharField(source='requested_by.full_name', read_only=True)
    project_code = serializers.CharField(source='budget.project.project_code', read_only=True)
    # writable so POST /api/extra-funds/ can create a real request
    budget = serializers.PrimaryKeyRelatedField(queryset=Budget.objects.all())
    department = serializers.PrimaryKeyRelatedField(queryset=Department.objects.all())

    class Meta:
        model = ExtraFundsRequest
        fields = ['id', 'budget', 'department', 'project_code', 'department_name',
                  'requested_by_name', 'requested_amount', 'currency', 'justification', 'status',
                  'review_note', 'reviewed_at', 'created_at']
        read_only_fields = ['status', 'review_note', 'reviewed_at']


# ── Resources ─────────────────────────────────────────────────────────────
class ResourceAllocationSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source='user.full_name', read_only=True)
    department_name = serializers.CharField(source='department.name', read_only=True)
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    # explicit so the Team roster can filter rows by project client-side
    project_id = serializers.UUIDField(read_only=True)

    class Meta:
        model = ResourceAllocation
        fields = ['id', 'project_id', 'project_code', 'user_name', 'department_name',
                  'project_role', 'workload_pct', 'allocated_from', 'allocated_to', 'is_active']


# ── Tasks ────────────────────────────────────────────────────────────────
class MilestoneSerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True)

    class Meta:
        model = Milestone
        fields = ['id', 'project_code', 'title', 'description', 'due_date',
                  'is_completed', 'client_approved', 'completed_at']


class TaskSerializer(serializers.ModelSerializer):
    # Business ID is auto-generated in Task.save() - never client-writable.
    task_code = serializers.CharField(read_only=True)
    project_id = serializers.UUIDField(source='project.id', read_only=True)
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    assignee = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.all(), required=False, allow_null=True)
    department = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), required=False, allow_null=True)
    milestone_title = serializers.CharField(source='milestone.title', read_only=True, default=None)
    department_name = serializers.CharField(source='department.name', read_only=True, default=None)
    assignee_name = serializers.CharField(source='assignee.full_name', read_only=True, default=None)
    assignee_role = serializers.CharField(source='assignee.role.name', read_only=True, default=None)
    parent_title = serializers.CharField(source='parent_task.title', read_only=True, default=None)
    subtask_count = serializers.IntegerField(source='subtasks.count', read_only=True)

    class Meta:
        model = Task
        fields = ['id', 'task_code', 'project_id', 'project_code', 'title', 'description', 'checklist',
                  'priority', 'status', 'progress_pct',
                  'blocker_reason', 'estimated_hours', 'actual_hours', 'due_date',
                  'assignee', 'assignee_name', 'assignee_role', 'department', 'milestone_title', 'department_name', 'parent_title',
                  'subtask_count', 'created_at']

    def validate_status(self, value):
        # Accept legacy "Review" and normalize to the canonical stored value.
        if value == 'Review':
            return 'In Review'
        return value

    def validate_checklist(self, value):
        """Execution checklist: a plain list of {text, done} steps."""
        if value is None:
            return []
        if not isinstance(value, list):
            raise serializers.ValidationError('Checklist must be a list of steps.')
        if len(value) > 100:
            raise serializers.ValidationError('A task can hold at most 100 checklist steps.')
        clean = []
        for item in value:
            if not isinstance(item, dict):
                raise serializers.ValidationError('Each checklist step must be an object.')
            text = str(item.get('text', '')).strip()
            if not text:
                continue
            if len(text) > 300:
                raise serializers.ValidationError('Checklist steps are limited to 300 characters.')
            clean.append({'text': text, 'done': bool(item.get('done'))})
        return clean


class TaskCommentSerializer(serializers.ModelSerializer):
    """GET/POST /api/tasks/<id>/comments/ — the working Comments section."""

    author_name = serializers.CharField(source='author.full_name', read_only=True, default=None)
    author_role = serializers.CharField(source='author.role.name', read_only=True, default=None)

    class Meta:
        model = TaskComment
        fields = ['id', 'task', 'author', 'author_name', 'author_role', 'body', 'created_at']
        read_only_fields = ['id', 'task', 'author', 'author_name', 'author_role', 'created_at']

    def validate_body(self, value):
        value = (value or '').strip()
        if not value:
            raise serializers.ValidationError('Comment cannot be empty.')
        if len(value) > 4000:
            raise serializers.ValidationError('Comment is limited to 4000 characters.')
        return value


class TaskCompletionReportSerializer(serializers.ModelSerializer):
    """POST /api/tasks/<id>/complete/ - mandatory completion report.

    Accepts EITHER a text report (report_summary) OR a file attachment
    (report_file) OR both, alongside a valid git_commit_id (7-40 hex).
    """

    submitted_by_name = serializers.CharField(source='submitted_by.full_name', read_only=True, default=None)
    report_file = serializers.FileField(required=False, allow_null=True)

    class Meta:
        model = TaskCompletionReport
        fields = ['id', 'task', 'submitted_by', 'submitted_by_name',
                  'git_commit_id', 'report_summary', 'report_file', 'submitted_at']
        read_only_fields = ['id', 'task', 'submitted_by', 'submitted_by_name', 'submitted_at']

    def validate_git_commit_id(self, value):
        value = (value or '').strip()
        if not (7 <= len(value) <= 40):
            raise serializers.ValidationError('Git commit id must be 7-40 characters.')
        if not all(c in '0123456789abcdefABCDEF' for c in value):
            raise serializers.ValidationError('Git commit id must be a hexadecimal SHA (0-9, a-f).')
        return value

    def validate_report_summary(self, value):
        return (value or '').strip()

    def validate(self, attrs):
        summary = (attrs.get('report_summary') or '').strip()
        has_file = bool(attrs.get('report_file'))
        if not summary and not has_file:
            raise serializers.ValidationError(
                'Provide a report summary, a report file attachment, or both.'
            )
        if summary and len(summary) < 10:
            raise serializers.ValidationError(
                {'report_summary': 'Completion report must be at least 10 characters.'}
            )
        attrs['report_summary'] = summary
        return attrs


class TaskAttachmentSerializer(serializers.ModelSerializer):
    """GET/POST /api/task-attachments/?task=<id> — the Attachments panel."""

    uploaded_by_name = serializers.CharField(source='uploaded_by.full_name', read_only=True, default=None)
    task_code = serializers.CharField(source='task.task_code', read_only=True)

    class Meta:
        model = TaskAttachment
        fields = ['id', 'task', 'task_code', 'file', 'original_name', 'content_type',
                  'size_bytes', 'uploaded_by_name', 'created_at']
        read_only_fields = ['id', 'original_name', 'content_type', 'size_bytes',
                            'uploaded_by_name', 'created_at']


class TaskDependencySerializer(serializers.ModelSerializer):
    """GET/POST /api/task-dependencies/?task=<id> — the Dependencies panel."""

    depends_on_code = serializers.CharField(source='depends_on_task.task_code', read_only=True)
    depends_on_title = serializers.CharField(source='depends_on_task.title', read_only=True)
    depends_on_status = serializers.CharField(source='depends_on_task.status', read_only=True)

    class Meta:
        model = TaskDependency
        fields = ['id', 'task', 'depends_on_task', 'depends_on_code',
                  'depends_on_title', 'depends_on_status']
        read_only_fields = ['id']


class DailyUpdateSerializer(serializers.ModelSerializer):
    author_name = serializers.CharField(source='author.full_name', read_only=True)
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    task_title = serializers.CharField(source='task.title', read_only=True, default=None)

    class Meta:
        model = DailyUpdate
        fields = ['id', 'project_code', 'task_title', 'author_name', 'summary',
                  'hours_logged', 'blockers', 'log_date', 'created_at']


# ── Quality ───────────────────────────────────────────────────────────────
class TestCaseSerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    created_by_name = serializers.CharField(source='created_by.full_name', read_only=True, default=None)

    class Meta:
        model = TestCase
        fields = ['id', 'project_code', 'title', 'steps', 'expected_result',
                  'execution_status', 'created_by_name']


class BugReportSerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    reporter_name = serializers.CharField(source='reporter.full_name', read_only=True, default=None)
    assignee_name = serializers.CharField(source='assignee.full_name', read_only=True, default=None)

    class Meta:
        model = BugReport
        fields = ['id', 'project_code', 'title', 'description', 'severity', 'status',
                  'reporter_name', 'assignee_name', 'screenshot_blob_url', 'created_at']


# ── Deployments & monitoring ──────────────────────────────────────────────
class DeploymentSerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    deployed_by_name = serializers.CharField(source='deployed_by.full_name', read_only=True, default=None)
    approved_by_name = serializers.CharField(source='approved_by.full_name', read_only=True, default=None)

    class Meta:
        model = Deployment
        fields = ['id', 'project_code', 'version', 'environment', 'checklist', 'status',
                  'deployed_by_name', 'approved_by_name', 'deployed_at']


class IncidentSerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    reported_by_name = serializers.CharField(source='reported_by.full_name', read_only=True, default=None)

    class Meta:
        model = Incident
        fields = ['id', 'project_code', 'title', 'severity', 'uptime_impact_mins',
                  'root_cause', 'status', 'reported_by_name', 'created_at']


# ── Notifications, reports ────────────────────────────────────────────────
class NotificationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Notification
        fields = ['id', 'category', 'title', 'body', 'link_url', 'is_read', 'created_at']


class SavedReportSerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True, default=None)
    generated_by_name = serializers.CharField(source='generated_by.full_name', read_only=True, default=None)

    class Meta:
        model = SavedReport
        fields = ['id', 'project_code', 'report_type', 'file_blob_url',
                  'is_client_visible', 'generated_by_name', 'created_at']


# ── Writable inputs: Create New Project wizard + task assignment ──────────
class AllocationInputSerializer(serializers.Serializer):
    """One row of Step 2 — staff allocation (UNIQUE project+user, ≤100% warn)."""

    user_id = serializers.PrimaryKeyRelatedField(queryset=User.objects.all(), source='user')
    department_id = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), source='department', required=False, allow_null=True)
    project_role = serializers.CharField(max_length=80)
    workload_pct = serializers.IntegerField(min_value=0, max_value=100)
    allocated_from = serializers.DateField()
    allocated_to = serializers.DateField()

    def validate(self, attrs):
        if attrs['allocated_to'] < attrs['allocated_from']:
            raise serializers.ValidationError('Allocation end date must be on or after the start date.')
        return attrs


class BudgetInputSerializer(serializers.Serializer):
    """Optional Step 3 — baseline budget."""

    total_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal('0'))
    contingency_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal('0'), required=False, default=0)
    currency = serializers.CharField(max_length=10, required=False, default='USD')


class MilestoneInputSerializer(serializers.Serializer):
    """Optional Step 3 — initial milestones."""

    title = serializers.CharField(max_length=200)
    due_date = serializers.DateField()
    description = serializers.CharField(required=False, allow_blank=True, default='')


class TaskInputSerializer(serializers.Serializer):
    """Optional Step 3 — initial work items (each gets an auto task_code)."""

    title = serializers.CharField(max_length=200)
    description = serializers.CharField(required=False, allow_blank=True, default='')
    priority = serializers.ChoiceField(choices=Task.Priority.choices, default=Task.Priority.MEDIUM)
    due_date = serializers.DateField(required=False, allow_null=True, default=None)
    assignee = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.all(), required=False, allow_null=True, default=None)
    department = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), required=False, allow_null=True, default=None)


class ProjectCreateSerializer(serializers.ModelSerializer):
    """POST /api/projects/ payload for the 3-step Create New Project wizard.

    The project_code is minted atomically in Project.save(); on success the
    provisioning chain runs inside one transaction: departments, allocations,
    optional budget/milestones/tasks, notifications.
    `self.warnings` collects non-fatal issues (e.g. combined workload >100%).
    """

    client_id = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.filter(role__name='Client'), source='client')
    manager_id = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.filter(role__name__in=['Manager', 'Admin']), source='manager')
    department_ids = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), many=True, required=False)
    allocations = AllocationInputSerializer(many=True, required=False)
    budget = BudgetInputSerializer(required=False)
    milestones = MilestoneInputSerializer(many=True, required=False)
    tasks = TaskInputSerializer(many=True, required=False)

    class Meta:
        model = Project
        fields = ['project_code', 'name', 'description', 'objectives', 'methodology',
                  'client_id', 'manager_id', 'start_date', 'target_end_date',
                  'requirements_doc_blob', 'department_ids', 'allocations', 'budget',
                  'milestones', 'tasks']
        read_only_fields = ['project_code']

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.warnings = []

    def validate(self, attrs):
        if attrs['target_end_date'] < attrs['start_date']:
            raise serializers.ValidationError('Target end date must be on or after the start date.')
        return attrs

    def create(self, validated_data):
        departments = validated_data.pop('department_ids', [])
        allocations = validated_data.pop('allocations', [])
        budget_data = validated_data.pop('budget', None)
        milestone_data = validated_data.pop('milestones', [])
        task_data = validated_data.pop('tasks', [])

        request = self.context.get('request')
        actor = request.user if request is not None and request.user.is_authenticated else None
        warnings = self.warnings

        with transaction.atomic():
            project = Project.objects.create(**validated_data)

            # ── Step 2: departments + allocations (workload ≤100% = warning) ─
            for department in departments:
                ProjectDepartment.objects.get_or_create(project=project, department=department)

            workload_totals = {
                row['user_id']: row['total']
                for row in ResourceAllocation.objects.filter(is_active=True)
                .values('user_id').annotate(total=Sum('workload_pct'))
            }
            seen_users = set()
            for entry in allocations:
                alloc_user = entry['user']
                if alloc_user.id in seen_users:
                    warnings.append(f'{alloc_user.full_name}: duplicate allocation row skipped.')
                    continue
                seen_users.add(alloc_user.id)
                department = entry.get('department') or alloc_user.department
                if department is None:
                    warnings.append(f'{alloc_user.full_name}: no department — allocation skipped.')
                    continue
                if ResourceAllocation.objects.filter(project=project, user=alloc_user).exists():
                    warnings.append(f'{alloc_user.full_name}: already allocated to this project — skipped.')
                    continue
                ResourceAllocation.objects.create(
                    project=project, user=alloc_user, department=department,
                    project_role=entry['project_role'], workload_pct=entry['workload_pct'],
                    allocated_from=entry['allocated_from'], allocated_to=entry['allocated_to'],
                )
                ProjectDepartment.objects.get_or_create(project=project, department=department)
                combined = workload_totals.get(alloc_user.id, 0) + entry['workload_pct']
                workload_totals[alloc_user.id] = combined
                if combined > 100:
                    warnings.append(
                        f'{alloc_user.full_name} reaches {combined}% combined workload across projects '
                        f'(limit is 100%).'
                    )

            # ── Step 3 (optional): budget, milestones, initial tasks ─────────
            if budget_data:
                Budget.objects.create(project=project, status=Budget.Status.DRAFT, **budget_data)

            for item in milestone_data:
                Milestone.objects.create(project=project, **item)

            created_tasks = []
            for item in task_data:
                created_tasks.append(Task.objects.create(project=project, created_by=actor, **item))

            # ── Dispatch notifications ──────────────────────────────────────
            def notify(recipient_id, title, body):
                if recipient_id:
                    Notification.objects.create(
                        recipient_id=recipient_id, project=project,
                        category=Notification.Category.SYSTEM,
                        title=title, body=body, link_url='/project',
                    )

            notify(
                project.manager_id,
                'New project assigned',
                f'You are now managing {project.project_code} — {project.name}.',
            )
            for entry in allocations:
                notify(
                    entry['user'].id,
                    'Added to project team',
                    f'Allocated {entry["workload_pct"]}% to {project.project_code} — {project.name} '
                    f'as {entry["project_role"]}.',
                )
            notify(
                project.client_id,
                'Project created',
                f'{project.project_code} — {project.name} is now live for tracking.',
            )
            for task in created_tasks:
                if task.assignee_id:
                    notify(
                        task.assignee_id,
                        'Task assigned',
                        f'{task.task_code} — {task.title} was assigned to you.',
                    )

        return project


class TaskCreateSerializer(serializers.ModelSerializer):
    """POST /api/tasks/ — assign work; task_code is minted in Task.save()."""

    project = serializers.PrimaryKeyRelatedField(queryset=Project.objects.all())
    assignee = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.all(), required=False, allow_null=True, default=None)
    department = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), required=False, allow_null=True, default=None)
    milestone = serializers.PrimaryKeyRelatedField(
        queryset=Milestone.objects.all(), required=False, allow_null=True, default=None)
    task_code = serializers.CharField(read_only=True)

    class Meta:
        model = Task
        fields = ['id', 'task_code', 'project', 'title', 'description', 'priority', 'status',
                  'due_date', 'estimated_hours', 'assignee', 'department', 'milestone']

    def create(self, validated_data):
        request = self.context.get('request')
        actor = request.user if request is not None and request.user.is_authenticated else None
        task = Task.objects.create(created_by=actor, **validated_data)
        if task.assignee_id:
            Notification.objects.create(
                recipient_id=task.assignee_id, project=task.project,
                category=Notification.Category.SYSTEM,
                title='Task assigned',
                body=f'{task.task_code} — {task.title} was assigned to you.',
                link_url='/task',
            )
        return task
