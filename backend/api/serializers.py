"""Read-only serializers for the React frontend + writable create inputs."""
from decimal import Decimal

from django.db import transaction
from django.db.models import Sum
from rest_framework import serializers

from accounts.models import Attendance, AuditLog, ClientProfile, Department, Role, User, next_employee_code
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
    # UUID, not IntegerField: int(UUID) serialized as a JSON number lost
    # precision in JS (7.337e+37) and broke every consumer of /users/?department
    # (Assign-Task auto-fill, Admin department filter)
    department = serializers.UUIDField(source='department_id', read_only=True)
    department_name = serializers.CharField(source='department.name', read_only=True, default=None)
    # performance_pct / workload_pct are STORED columns (accounts_user) kept in
    # sync by the signal receivers in tasks/signals.py + resources/signals.py;
    # they are read directly, never recomputed here.
    performance_pct = serializers.IntegerField(read_only=True)
    workload_pct = serializers.IntegerField(read_only=True)
    # Profile photo (Settings → avatar upload); null → initials fallback.
    avatar_url = serializers.SerializerMethodField()
    # Task counts still annotated in UserViewSet.get_queryset for the roster.
    tasks_assigned = serializers.SerializerMethodField()
    tasks_completed = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ['id', 'employee_code', 'email', 'full_name', 'designation', 'role_name',
                  'department', 'department_name', 'availability', 'avatar_url', 'is_active',
                  'is_staff', 'tasks_assigned', 'tasks_completed', 'performance_pct',
                  'workload_pct', 'last_seen_at', 'created_at']

    def get_avatar_url(self, obj):
        if not obj.avatar_blob_path:
            return None
        from django.conf import settings
        return settings.MEDIA_URL + obj.avatar_blob_path.lstrip('/')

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


class DepartmentSerializer(serializers.ModelSerializer):
    head_name = serializers.CharField(source='head.full_name', read_only=True, default=None)
    head_id = serializers.UUIDField(read_only=True)   # deep-link to the head's profile
    member_count = serializers.IntegerField(source='members.count', read_only=True)

    class Meta:
        model = Department
        fields = ['id', 'name', 'code', 'head_name', 'head_id', 'description',
                  'member_count', 'created_at']


class AuditLogSerializer(serializers.ModelSerializer):
    actor_name = serializers.CharField(source='actor.full_name', read_only=True, default=None)
    actor_id = serializers.UUIDField(read_only=True)   # deep-link to the actor's profile

    class Meta:
        model = AuditLog
        fields = ['id', 'actor_name', 'actor_id', 'action', 'target_model', 'target_id',
                  'metadata', 'ip_address', 'created_at']


# ── Projects ──────────────────────────────────────────────────────────────
class ProjectListSerializer(serializers.ModelSerializer):
    # Business ID is auto-generated in Project.save() — never client-writable.
    project_code = serializers.CharField(read_only=True)
    manager_name = serializers.CharField(source='manager.full_name', read_only=True)
    manager_id = serializers.UUIDField(read_only=True)   # deep-link to the PM's profile
    client_name = serializers.CharField(source='client.full_name', read_only=True)
    client_email = serializers.CharField(source='client.email', read_only=True)
    # Reverse M:N (ProjectDepartment) can't traverse manager→child via source,
    # so DRF silently SkipField'd it — read the linked names explicitly.
    departments = serializers.SerializerMethodField()
    budget_total = serializers.SerializerMethodField()
    tasks_total = serializers.IntegerField(source='tasks.count', read_only=True)
    tasks_completed = serializers.SerializerMethodField()
    completion_percentage = serializers.FloatField(read_only=True)
    # Requirement documents attached at create time (item 5) — download links.
    requirement_documents = serializers.SerializerMethodField()

    class Meta:
        model = Project
        fields = ['id', 'project_code', 'name', 'status', 'methodology', 'manager_name',
                  'manager_id', 'client_name', 'client_email', 'departments', 'start_date',
                  'target_end_date', 'description', 'objectives', 'requirements_doc_blob',
                  'budget_total', 'tasks_total', 'tasks_completed', 'completion_percentage',
                  'requirement_documents', 'created_at']

    def get_budget_total(self, obj):
        b = obj.budgets.first()
        return str(b.total_amount) if b else None

    def get_tasks_completed(self, obj):
        return obj.tasks.filter(status=Task.Status.COMPLETED).count()

    def get_departments(self, obj):
        # STORED column (projects_project.departments_involved), kept in sync
        # by the receivers in projects/signals.py — read as-is, no recompute.
        return obj.departments_involved or []

    def get_requirement_documents(self, obj):
        return [
            {
                'id': str(d.id),
                'title': d.title,
                'url': d.blob_url,
                'file_name': (d.blob_url or '').rsplit('/', 1)[-1],
                'uploaded_at': d.created_at.isoformat(),
            }
            for d in obj.documents.filter(doc_type='Requirement')
        ]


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
    # Project UUID so the Budget page's project cards can load a scope (item 3).
    project_id = serializers.UUIDField(source='project.id', read_only=True)
    approved_by_name = serializers.CharField(source='approved_by.full_name', read_only=True, default=None)
    allocations = DepartmentAllocationSerializer(many=True, read_only=True)
    expenses = ExpenseSerializer(many=True, read_only=True)

    class Meta:
        model = Budget
        fields = ['id', 'project_code', 'project_name', 'project_id', 'total_amount',
                  'contingency_amount', 'spent_amount', 'currency', 'status',
                  'approved_by_name', 'approved_at', 'allocations', 'expenses']


class ExtraFundsRequestSerializer(serializers.ModelSerializer):
    department_name = serializers.CharField(source='department.name', read_only=True)
    requested_by_name = serializers.CharField(source='requested_by.full_name', read_only=True)
    project_code = serializers.CharField(source='budget.project.project_code', read_only=True)
    # read-only ids so the Budget page can deep-link to the project / requester
    project_id = serializers.UUIDField(source='budget.project.id', read_only=True)
    requested_by_id = serializers.UUIDField(read_only=True)
    # writable so POST /api/extra-funds/ can create a real request
    budget = serializers.PrimaryKeyRelatedField(queryset=Budget.objects.all())
    department = serializers.PrimaryKeyRelatedField(queryset=Department.objects.all())

    class Meta:
        model = ExtraFundsRequest
        fields = ['id', 'budget', 'department', 'project_code', 'project_id',
                  'department_name', 'requested_by_name', 'requested_by_id',
                  'requested_amount', 'currency', 'justification', 'status',
                  'review_note', 'reviewed_at', 'created_at']
        read_only_fields = ['status', 'review_note', 'reviewed_at']


# ── Resources ─────────────────────────────────────────────────────────────
class ResourceAllocationSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source='user.full_name', read_only=True)
    department_name = serializers.CharField(source='department.name', read_only=True)
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    # explicit so the Team roster can filter rows by project client-side, and
    # list rows can deep-link to the member's profile (user_id) / the project
    project_id = serializers.UUIDField(read_only=True)
    user_id = serializers.UUIDField(read_only=True)

    class Meta:
        model = ResourceAllocation
        fields = ['id', 'project_id', 'project_code', 'user_id', 'user_name', 'department_name',
                  'project_role', 'workload_pct', 'allocated_from', 'allocated_to', 'is_active']


class ResourceAllocationWriteSerializer(serializers.ModelSerializer):
    """POST /api/allocations/ — add a member to a project's team after creation.

    RBAC lives in `CanManageTeam` (Admin & Manager, scope-checked); this layer
    enforces row rules: internal staff only, no duplicate membership, sane
    dates. Department defaults to the member's own — the resources/signals.py
    receivers persist workload_pct and the project's departments_involved.
    """

    class Meta:
        model = ResourceAllocation
        fields = ['id', 'project', 'user', 'department', 'project_role',
                  'workload_pct', 'allocated_from', 'allocated_to']
        # the model's unique (project, user) is enforced in validate() with a
        # friendlier message than DRF's auto UniqueTogetherValidator
        validators = []

    # optional: defaults to the member's own department in validate()
    department = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), required=False)

    def validate(self, attrs):
        user = attrs.get('user')
        if user is not None:
            role = user.role.name if user.role_id else None
            if role == 'Client':
                raise serializers.ValidationError({'user': 'Clients cannot be added to a project team.'})
            if not attrs.get('department'):
                if user.department_id:
                    attrs['department'] = user.department
                else:
                    raise serializers.ValidationError(
                        {'department': f'{user.full_name} has no department — assign one first.'})
        frm, to = attrs.get('allocated_from'), attrs.get('allocated_to')
        if frm and to and to < frm:
            raise serializers.ValidationError({'allocated_to': 'End date must be on or after the start date.'})
        project, member = attrs.get('project'), attrs.get('user')
        if project is not None and member is not None:
            dup = ResourceAllocation.objects.filter(project=project, user=member)
            if self.instance is not None:
                dup = dup.exclude(pk=self.instance.pk)
            if dup.exists():
                raise serializers.ValidationError(
                    {'user': f'{member.full_name} is already on this project team.'})
        return attrs


# ── Tasks ────────────────────────────────────────────────────────────────
class MilestoneSerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    # writable so POST /api/projects/<id>/milestones/ can attach the row
    project = serializers.PrimaryKeyRelatedField(queryset=Project.objects.all())

    class Meta:
        model = Milestone
        fields = ['id', 'project', 'project_code', 'title', 'description', 'due_date',
                  'is_completed', 'client_approved', 'completed_at']
        read_only_fields = ['id', 'project_code', 'is_completed', 'client_approved', 'completed_at']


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
    git_commit_url = serializers.CharField(
        required=False, allow_blank=True, allow_null=True, default='',
        max_length=500,
    )

    class Meta:
        model = TaskCompletionReport
        fields = ['id', 'task', 'submitted_by', 'submitted_by_name',
                  'git_commit_id', 'git_commit_url', 'report_summary', 'report_file',
                  'submitted_at']
        read_only_fields = ['id', 'task', 'submitted_by', 'submitted_by_name', 'submitted_at']

    def validate_git_commit_url(self, value):
        import re as _re
        value = (value or '').strip()
        if not value:
            return ''
        if len(value) > 500:
            raise serializers.ValidationError('Git commit URL is limited to 500 characters.')
        if not _re.match(r'^https?://\S+$', value):
            raise serializers.ValidationError(
                'Git commit URL must start with http:// or https:// (e.g. a GitHub/GitLab/Azure DevOps commit permalink).'
            )
        return value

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


# ── Attendance (accounts_attendance) ─────────────────────────────────────
class AttendanceSerializer(serializers.ModelSerializer):
    """GET/POST /api/attendance/ and /api/accounts/me/attendance/ — self log."""

    user_name = serializers.CharField(source='user.full_name', read_only=True, default=None)
    user = serializers.PrimaryKeyRelatedField(queryset=User.objects.all(), required=False)

    class Meta:
        model = Attendance
        fields = ['id', 'user', 'user_name', 'date', 'check_in_time', 'check_out_time',
                  'status', 'notes', 'created_at', 'updated_at']
        read_only_fields = ['id', 'user', 'user_name', 'created_at', 'updated_at']

    def validate_status(self, value):
        if value not in dict(Attendance.Status.choices):
            raise serializers.ValidationError(
                f'Invalid status. Choose one of: {", ".join(v for v, _ in Attendance.Status.choices)}.')
        return value


# ── Client profile (accounts_clientprofile) ──────────────────────────────
class ClientProfileSerializer(serializers.ModelSerializer):
    company_name = serializers.CharField(max_length=200)
    contact_phone = serializers.CharField(max_length=30, required=False, allow_blank=True, default='')
    full_name = serializers.CharField(source='user.full_name', read_only=True)
    email = serializers.EmailField(source='user.email', read_only=True)
    created_by_name = serializers.CharField(source='created_by.full_name', read_only=True, default=None)

    class Meta:
        model = ClientProfile
        fields = ['id', 'user', 'full_name', 'email', 'company_name', 'contact_phone',
                  'industry', 'address', 'created_by_name', 'created_at']
        read_only_fields = ['id', 'user', 'full_name', 'email', 'created_by_name', 'created_at']


class NewClientInputSerializer(serializers.Serializer):
    """Inline "+ Add New Client" during project creation.

    Persists an accounts_user with the Client role plus an
    accounts_clientprofile row (company / contact details).
    """

    full_name = serializers.CharField(max_length=150)
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True, min_length=8, max_length=128)
    company_name = serializers.CharField(max_length=200)
    contact_phone = serializers.CharField(max_length=30, required=False, allow_blank=True, default='')
    industry = serializers.CharField(max_length=100, required=False, allow_blank=True, default='')
    address = serializers.CharField(required=False, allow_blank=True, default='')

    def validate_email(self, value):
        value = value.strip().lower()
        if User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError('An account with this email already exists.')
        return value

    def validate_full_name(self, value):
        value = (value or '').strip()
        if not value:
            raise serializers.ValidationError('Full name is required.')
        return value

    def create(self, validated_data):
        from django.db import transaction

        client_role = Role.objects.filter(name='Client').first()
        if client_role is None:
            raise serializers.ValidationError('Client role is not configured.')

        with transaction.atomic():
            # Flat sequence ID (EMP-0001, EMP-0002, …) — same pool as every
            # other account; no CLI-/role sub-categories.
            code = next_employee_code()

            user = User.objects.create_user(
                email=validated_data['email'],
                password=validated_data['password'],
                employee_code=code,
                full_name=validated_data['full_name'],
                designation=validated_data.get('company_name') or 'Client',
                role=client_role,
                is_active=True,
            )
            profile = ClientProfile.objects.create(
                user=user,
                company_name=validated_data['company_name'],
                contact_phone=validated_data.get('contact_phone') or '',
                industry=validated_data.get('industry') or None,
                address=validated_data.get('address') or None,
                created_by=self.context['request'].user
                if self.context.get('request') and self.context['request'].user.is_authenticated else None,
            )
        return profile


# ── Milestone / deliverable change requests (tasks_milestonechangerequest) ─
class MilestoneChangeRequestSerializer(serializers.ModelSerializer):
    requested_by_name = serializers.CharField(source='requested_by.full_name', read_only=True, default=None)
    reviewed_by_name = serializers.CharField(source='reviewed_by.full_name', read_only=True, default=None)
    project_code = serializers.CharField(source='project.project_code', read_only=True)
    project = serializers.PrimaryKeyRelatedField(queryset=Project.objects.all())

    class Meta:
        model = MilestoneChangeRequest
        fields = ['id', 'project', 'project_code', 'target_type', 'target_id', 'action_type',
                  'requested_by', 'requested_by_name', 'proposed_title', 'proposed_description',
                  'proposed_due_date', 'justification', 'status', 'reviewed_by', 'reviewed_by_name',
                  'review_note', 'reviewed_at', 'created_at']
        read_only_fields = ['id', 'requested_by', 'status', 'reviewed_by', 'review_note',
                            'reviewed_at', 'created_at']

    def validate(self, attrs):
        action = attrs.get('action_type')
        target = attrs.get('target_type')
        if target not in dict(MilestoneChangeRequest.TargetType.choices):
            raise serializers.ValidationError(
                {'target_type': 'Choose Milestone or Deliverable.'})
        if action not in dict(MilestoneChangeRequest.ActionType.choices):
            raise serializers.ValidationError({'action_type': 'Choose Create or Change.'})
        if action == MilestoneChangeRequest.ActionType.CHANGE:
            if not attrs.get('target_id'):
                raise serializers.ValidationError(
                    {'target_id': 'A target row id is required for a Change request.'})
            # target_id must point at a milestone or deliverable of this project
            if target == MilestoneChangeRequest.TargetType.MILESTONE:
                if not Milestone.objects.filter(pk=attrs['target_id'], project=attrs['project']).exists():
                    raise serializers.ValidationError({'target_id': 'Milestone not found in this project.'})
            else:
                if not ProjectDocument.objects.filter(pk=attrs['target_id'], project=attrs['project']).exists():
                    raise serializers.ValidationError({'target_id': 'Deliverable not found in this project.'})
        if not (attrs.get('proposed_title') or '').strip():
            raise serializers.ValidationError({'proposed_title': 'Proposed title is required.'})
        if not (attrs.get('justification') or '').strip():
            raise serializers.ValidationError({'justification': 'Justification is required.'})
        return attrs


# ── Cost history (finance_costhistory) ───────────────────────────────────
class CostHistorySerializer(serializers.ModelSerializer):
    project_code = serializers.CharField(source='project.project_code', read_only=True, default=None)
    department_name = serializers.CharField(source='department.name', read_only=True, default=None)
    actor_name = serializers.CharField(source='actor.full_name', read_only=True, default=None)

    class Meta:
        model = CostHistory
        fields = ['id', 'project', 'project_code', 'budget', 'department', 'department_name',
                  'event_type', 'reference_id', 'amount', 'currency', 'actor', 'actor_name',
                  'notes', 'recorded_at']
        read_only_fields = fields


# ── Admin user access (Admin-only) ───────────────────────────────────────
class AdminUserSerializer(serializers.ModelSerializer):
    """Writable account row for /api/admin/users/ (role, dept, active, code)."""

    role_name = serializers.CharField(source='role.name', read_only=True)
    department_name = serializers.CharField(source='department.name', read_only=True, default=None)
    password = serializers.CharField(write_only=True, required=False, allow_blank=True, default='')

    class Meta:
        model = User
        fields = ['id', 'employee_code', 'email', 'full_name', 'designation', 'password',
                  'role', 'role_name', 'department', 'department_name', 'is_active',
                  'availability', 'created_at']
        read_only_fields = ['id', 'role_name', 'department_name', 'availability', 'created_at']
        # Blank/omitted → the backend assigns the next sequence ID (EMP-00XX).
        extra_kwargs = {'employee_code': {'required': False, 'allow_blank': True}}

    def validate_employee_code(self, value):
        value = (value or '').strip()
        if not value:
            # Auto-assigned in create() from the shared EMP-#### sequence.
            return ''
        qs = User.objects.filter(employee_code=value)
        if self.instance is not None:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError('This employee ID is already in use.')
        return value

    def validate_email(self, value):
        value = (value or '').strip().lower()
        qs = User.objects.filter(email__iexact=value)
        if self.instance is not None:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError('This email is already in use.')
        return value

    def validate_role(self, value):
        if value is None:
            raise serializers.ValidationError('Role is required.')
        return value

    def create(self, validated_data):
        code = (validated_data.get('employee_code') or '').strip()
        if not code:
            # Flat sequence for every role — no manual/sub-category codes.
            validated_data['employee_code'] = next_employee_code()
        password = validated_data.pop('password', '') or ''
        user = User(**{k: v for k, v in validated_data.items() if k != 'password'})
        if password:
            user.set_password(password)
        else:
            user.set_unusable_password()
        user.save()
        return user

    def update(self, instance, validated_data):
        if 'employee_code' in validated_data and not (validated_data.get('employee_code') or '').strip():
            # Blank edit = keep the existing ID rather than clearing it.
            validated_data.pop('employee_code')
        password = validated_data.pop('password', '') or ''
        for k, v in validated_data.items():
            setattr(instance, k, v)
        if password:
            instance.set_password(password)
        instance.save()
        return instance


class AdminRoleSerializer(serializers.ModelSerializer):
    """GET/PATCH /api/admin/roles/ — module-level permissions JSON."""

    user_count = serializers.IntegerField(source='users.count', read_only=True)

    class Meta:
        model = Role
        fields = ['id', 'name', 'permissions', 'description', 'user_count', 'created_at']
        read_only_fields = ['id', 'name', 'user_count', 'created_at']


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
    currency = serializers.CharField(max_length=10, required=False, default='INR')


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
                budget = Budget.objects.create(project=project, status=Budget.Status.DRAFT, **budget_data)
                from django.utils import timezone as _tz
                CostHistory.objects.create(
                    project=project, budget=budget,
                    event_type=CostHistory.EventType.BUDGET_CREATED,
                    reference_id=str(budget.id), amount=budget.total_amount,
                    currency=budget.currency or 'INR',
                    actor=actor, notes='Baseline budget created with project',
                    recorded_at=_tz.now(),
                )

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
        queryset=User.objects.filter(is_active=True), required=False, allow_null=True, default=None)
    department = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), required=False, allow_null=True, default=None)
    milestone = serializers.PrimaryKeyRelatedField(
        queryset=Milestone.objects.all(), required=False, allow_null=True, default=None)
    task_code = serializers.CharField(read_only=True)

    class Meta:
        model = Task
        fields = ['id', 'task_code', 'project', 'title', 'description', 'priority', 'status',
                  'due_date', 'estimated_hours', 'assignee', 'department', 'milestone']

    def validate_assignee(self, user):
        """Eligible assignees: active internal staff — Clients never get tasks
        (mirrors the transfer rule); deactivated accounts are not selectable."""
        if user is None:
            return user
        if not user.is_active:
            raise serializers.ValidationError('Cannot assign a task to a deactivated user.')
        if user.role_id and user.role.name == 'Client':
            raise serializers.ValidationError('Tasks cannot be assigned to a Client.')
        return user

    def create(self, validated_data):
        # `created_by` is injected by TaskViewSet.perform_create via
        # serializer.save(created_by=user) — pop it instead of passing the kwarg
        # a second time (that raised TypeError: got multiple values for
        # keyword argument 'created_by' on every task creation).
        request = self.context.get('request')
        actor = validated_data.pop('created_by', None) or (
            request.user if request is not None and request.user.is_authenticated else None)
        task = Task.objects.create(created_by=actor, **validated_data)
        if task.assignee_id:
            Notification.objects.create(
                recipient_id=task.assignee_id, project=task.project,
                category=Notification.Category.TASK,
                title='Task assigned',
                body=f'{task.task_code} — {task.title} was assigned to you.',
                link_url=f'/tasks/{task.id}',
            )
        return task
