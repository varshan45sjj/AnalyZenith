"""Read-only viewsets + auth/stats endpoints for the React frontend.

Write endpoints (project creation, task assignment) enforce the RBAC matrix:
POST /api/projects/ is Admin+Manager only, task writes are role-scoped, and
every internal role receives a multi-project scope via /api/my-projects/.
"""
from django.core.files.storage import default_storage
from django.db.models import Q, Count, Sum
from django.utils.text import get_valid_filename
from rest_framework import status, viewsets
from rest_framework.authtoken.models import Token
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, BasePermission, IsAuthenticated, SAFE_METHODS
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import Attendance, AuditLog, ClientProfile, Department, Role, User
from deployments.models import Deployment
from development.models import DailyUpdate
from finance.models import Budget, CostHistory, Expense, ExtraFundsRequest
from monitoring.models import Incident
from notifications.models import Notification
from projects.models import Project, ProjectDocument
from quality.models import BugReport, TestCase
from reports.models import SavedReport
from resources.models import ResourceAllocation
from tasks.models import (
    Milestone, MilestoneChangeRequest, Task, TaskActivity, TaskAttachment, TaskComment, TaskCompletionReport, TaskDependency,
)

from . import serializers as s

# NOTE: demo API reads are open; tighten to IsAuthenticated for production.
PERMISSION = [AllowAny]


# ── RBAC helpers ──────────────────────────────────────────────────────────
def role_name(user):
    if user is not None and getattr(user, 'is_authenticated', False) and user.role_id:
        return user.role.name
    return None


def project_pk_param(value):
    """Resolve a `?project=` query param to a Project UUID pk.

    Accepts either a raw UUID or a project_code (`AZ-Proj-…`); returns None
    when it cannot resolve, so callers can return an empty page instead of 500.
    """
    import uuid as _uuid
    try:
        return _uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        pass
    return Project.objects.filter(project_code=str(value)).values_list('pk', flat=True).first()


def _parse_date(value):
    """'YYYY-MM-DD' → datetime.date, or None when empty/invalid."""
    from datetime import datetime as _dt
    if not value:
        return None
    try:
        return _dt.strptime(str(value)[:10], '%Y-%m-%d').date()
    except (ValueError, TypeError):
        return None


def scoped_projects_for(user):
    """Projects visible to `user` per the multi-project RBAC matrix.

    Returns None meaning "unrestricted" (Admin, or the open demo read path),
    otherwise a Project queryset:
      Manager          → projects they manage ∪ projects they are allocated to
      Department Head  → M:N project↔department links ∪ allocations
      Employee         → resource allocations ∪ projects with tasks assigned
      Client           → own projects (client_id, 1:N) only
    """
    role = role_name(user)
    if role is None:
        return None
    if role == 'Admin':
        return None
    if role == 'Client':
        return Project.objects.filter(client=user)

    scope = Q()
    if role == 'Manager':
        scope |= Q(manager=user)
    if role in ('Manager', 'Department Head', 'Employee'):
        scope |= Q(resource_allocations__user=user)
    if role == 'Department Head' and user.department_id:
        scope |= Q(project_departments__department=user.department)
    if role == 'Employee':
        scope |= Q(tasks__assignee=user)
    if not scope:
        return Project.objects.none()
    return Project.objects.filter(scope).distinct()


class CanWriteProjects(BasePermission):
    """Create/Edit projects → Admin & Manager; delete → Admin only."""

    message = 'Only Admin and Manager can create or modify projects.'

    def has_permission(self, request, view):
        if request.method in SAFE_METHODS:
            return True
        role = role_name(request.user)
        if role is None:
            return False
        if getattr(view, 'action', None) == 'destroy':
            return role == 'Admin'
        return role in ('Admin', 'Manager')


class CanWriteTasks(BasePermission):
    """Create/assign tasks → Admin, Manager, Department Head.
    Update (status/hours/checklist) also allows Employee; delete → Admin/Manager;
    Client never writes."""

    message = 'Your role cannot create or modify tasks.'

    def has_permission(self, request, view):
        if request.method in SAFE_METHODS:
            return True
        role = role_name(request.user)
        if role is None:
            return False
        action = getattr(view, 'action', None)
        if action == 'create':
            return role in ('Admin', 'Manager', 'Department Head', 'Team Lead')
        if action == 'destroy':
            return role in ('Admin', 'Manager')
        return role in ('Admin', 'Manager', 'Department Head', 'Team Lead', 'Employee')


def user_profile(user):
    """Shape returned to the SPA after login / on session restore."""
    return {
        'id': str(user.id),
        'email': user.email,
        'employee_code': user.employee_code,
        'full_name': user.full_name,
        'designation': user.designation,
        'role': user.role.name if user.role_id else None,
        'department': user.department.name if user.department_id else None,
        'department_code': user.department.code if user.department_id else None,
        'is_staff': user.is_staff,
        'permissions': user.role.permissions if user.role_id else {},
    }


class LoginView(APIView):
    """POST {email, password} → {token, user} for the React SPA."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        email = (request.data.get('email') or '').strip().lower()
        password = request.data.get('password') or ''
        if not email or not password:
            return Response({'detail': 'Email and password are required.'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            user = User.objects.select_related('role', 'department').get(email__iexact=email)
        except User.DoesNotExist:
            return Response({'detail': 'Invalid email or password.'}, status=status.HTTP_401_UNAUTHORIZED)

        if not user.is_active:
            return Response({'detail': 'This account is deactivated.'}, status=status.HTTP_403_FORBIDDEN)
        if not user.check_password(password):
            return Response({'detail': 'Invalid email or password.'}, status=status.HTTP_401_UNAUTHORIZED)

        token, _ = Token.objects.get_or_create(user=user)
        return Response({'token': token.key, 'user': user_profile(user)})


class MeView(APIView):
    """GET with Authorization: Token … → current user profile (session restore)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(user_profile(request.user))


class LogoutView(APIView):
    """POST → invalidate the presented token."""

    permission_classes = [IsAuthenticated]

    def post(self, request):
        Token.objects.filter(user=request.user).delete()
        return Response({'detail': 'Signed out.'})


class MyProjectsView(APIView):
    """GET → the signed-in user's project scope + combined workload.

    Powers the Project Switcher on every module: Admin sees all, Manager their
    managed projects, Dept Head their department's projects, Employee their
    allocations, Client their own projects. `workload_warning` flags a combined
    workload_pct above 100%.
    """

    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = request.user
        scope = scoped_projects_for(user)
        projects_qs = Project.objects.all() if scope is None else scope
        projects_qs = (
            projects_qs.select_related('manager', 'client')
            .prefetch_related('project_departments__department', 'budgets')
            .order_by('-created_at')
        )

        my_allocations = ResourceAllocation.objects.filter(user=user, is_active=True)
        workload_by_project = {a.project_id: a.workload_pct for a in my_allocations}
        total_workload = sum(workload_by_project.values())

        role = role_name(user) or ''
        projects = []
        for project in projects_qs:
            data = s.ProjectListSerializer(project).data
            data['my_workload_pct'] = workload_by_project.get(project.id, 0)
            if role == 'Manager' and project.manager_id == user.id:
                data['my_role'] = 'Manager'
            elif role == 'Client' and project.client_id == user.id:
                data['my_role'] = 'Client'
            elif project.id in workload_by_project:
                data['my_role'] = 'Allocated'
            elif role == 'Department Head':
                data['my_role'] = 'Department'
            else:
                data['my_role'] = role
            projects.append(data)

        return Response({
            'projects': projects,
            'total_workload_pct': total_workload,
            'workload_warning': total_workload > 100,
        })


class StatsView(APIView):
    permission_classes = PERMISSION

    def get(self, request):
        return Response({
            'projects': Project.objects.count(),
            'active_projects': Project.objects.exclude(status__in=['Closed', 'Initiation']).count(),
            'users': User.objects.count(),
            'departments': Department.objects.count(),
            'tasks': Task.objects.count(),
            'open_tasks': Task.objects.exclude(status__in=['Completed']).count(),
            'blocked_tasks': Task.objects.filter(status='Blocked').count(),
            'bugs': BugReport.objects.count(),
            'open_bugs': BugReport.objects.exclude(status__in=['Closed', 'Verified']).count(),
            'deployments': Deployment.objects.count(),
            'incidents': Incident.objects.count(),
            'budget_total': Budget.objects.aggregate(v=Sum('total_amount'))['v'] or 0,
            'budget_spent': Budget.objects.aggregate(v=Sum('spent_amount'))['v'] or 0,
            'unread_notifications': Notification.objects.filter(is_read=False).count(),
            'tasks_by_status': dict(Task.objects.values('status').annotate(n=Count('id')).values_list('status', 'n')),
            'bugs_by_severity': dict(BugReport.objects.values('severity').annotate(n=Count('id')).values_list('severity', 'n')),
        })


class RoleViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Role.objects.all()
    serializer_class = s.RoleSerializer
    permission_classes = PERMISSION


class DepartmentViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Department.objects.select_related('head').prefetch_related('members')
    serializer_class = s.DepartmentSerializer
    permission_classes = PERMISSION


class UserViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = User.objects.select_related('role', 'department')
    serializer_class = s.UserSerializer
    permission_classes = PERMISSION

    def get_queryset(self):
        qs = super().get_queryset()
        # Real performance: assigned vs completed tasks per user (Team roster).
        # Aliases avoid clashing with the reverse relation name `tasks_assigned`.
        qs = qs.annotate(
            assigned_count=Count('tasks_assigned', distinct=True),
            completed_count=Count(
                'tasks_assigned',
                filter=Q(tasks_assigned__status='Completed'),
                distinct=True,
            ),
        )
        role = self.request.query_params.get('role')          # ?role=Manager
        if role:
            qs = qs.filter(role__name=role)
        department = self.request.query_params.get('department')  # ?department=<id>
        if department:
            qs = qs.filter(department_id=department)
        active = self.request.query_params.get('active')      # ?active=true
        if active in ('true', '1'):
            qs = qs.filter(is_active=True)
        return qs

    # ── Team roster availability (Admin / Manager / Department Head) ──────
    @action(detail=True, methods=['patch'], url_path='availability')
    def set_availability(self, request, pk=None):
        if role_name(request.user) not in ('Admin', 'Manager', 'Department Head'):
            return Response({'detail': 'Your role cannot change team availability.'},
                            status=status.HTTP_403_FORBIDDEN)
        value = request.data.get('availability')
        if value not in dict(User.AVAILABILITY_CHOICES):
            return Response(
                {'detail': f'Invalid availability. Choose one of: '
                           f'{", ".join(v for v, _ in User.AVAILABILITY_CHOICES)}.'},
                status=status.HTTP_400_BAD_REQUEST)
        user = self.get_object()
        user.availability = value
        user.save(update_fields=['availability'])
        # get_object() runs get_queryset(), so the performance annotations exist
        return Response(s.UserSerializer(user).data)


class AuditLogViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AuditLog.objects.select_related('actor')[:100]
    serializer_class = s.AuditLogSerializer
    permission_classes = PERMISSION


class ProjectViewSet(viewsets.ModelViewSet):
    """GET stays open for the demo; writes enforce CanWriteProjects
    (create/edit → Admin & Manager, delete → Admin) and reads are scoped to
    the caller's multi-project matrix."""

    queryset = Project.objects.select_related('manager', 'client').prefetch_related(
        'project_departments__department', 'budgets')
    serializer_class = s.ProjectListSerializer
    permission_classes = [CanWriteProjects]

    def get_serializer_class(self):
        if self.action == 'create':
            return s.ProjectCreateSerializer
        return s.ProjectListSerializer

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(pk__in=scope)
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(pk=pid) if pid else qs.none()
        return qs

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        project = serializer.save()
        data = s.ProjectListSerializer(project, context=self.get_serializer_context()).data
        return Response(
            {'project': data, 'warnings': serializer.warnings},
            status=status.HTTP_201_CREATED,
        )

    # ── PATCH /api/projects/<id>/due-date/ — Admin & Manager only ───────────
    @action(detail=True, methods=['patch'], url_path='due-date')
    def due_date(self, request, pk=None):
        if role_name(request.user) not in ('Admin', 'Manager'):
            raise PermissionDenied('Only Admin and Manager can change a project due date.')

        project = self.get_object()
        new_date = _parse_date(request.data.get('due_date') or request.data.get('target_end_date'))
        if new_date is None:
            return Response(
                {'due_date': ['Use the format YYYY-MM-DD (e.g. 2026-12-31).']},
                status=status.HTTP_400_BAD_REQUEST,
            )

        old_date = project.target_end_date
        project.target_end_date = new_date
        project.save(update_fields=['target_end_date'])

        actor = request.user.id
        recipients = [r for r in (project.manager_id, project.client_id) if r and r != actor]
        notify(
            recipients,
            'Project due date changed',
            f'{project.project_code} — {project.name} target end date moved from '
            f'{old_date} to {new_date}.',
            project=project,
            link_url='/project',
        )
        return Response(s.ProjectListSerializer(project).data)


class ProjectDocumentViewSet(viewsets.ModelViewSet):
    """Deliverables tab — GET/POST/DELETE /api/project-documents/?project=<id>.

    Accepts either a real file upload (multipart `file`) or a plain link
    (`blob_url`); uploaded bytes land in MEDIA_ROOT and are served back at
    /media/… in development.
    """

    queryset = ProjectDocument.objects.select_related('project', 'uploaded_by')
    serializer_class = s.ProjectDocumentSerializer
    permission_classes = PERMISSION
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    http_method_names = ['get', 'post', 'delete', 'head', 'options']

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(project__in=scope)
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(project_id=pid) if pid else qs.none()
        return qs

    def create(self, request, *args, **kwargs):
        if role_name(request.user) not in ('Admin', 'Manager', 'Department Head'):
            return Response({'detail': 'Only Admin, Manager and Department Head can add project documents.'},
                            status=status.HTTP_403_FORBIDDEN)

        payload = {k: request.data.get(k) for k in request.data.keys()}
        upload = request.FILES.get('file')
        if upload is not None:
            if upload.size > 10 * 1024 * 1024:
                return Response({'file': ['Files are limited to 10 MB.']}, status=status.HTTP_400_BAD_REQUEST)
            if not payload.get('title'):
                payload['title'] = upload.name[:200]

        serializer = self.get_serializer(data=payload)
        serializer.is_valid(raise_exception=True)
        if not payload.get('blob_url') and upload is None:
            return Response({'blob_url': ['Attach a file or paste a link.']}, status=status.HTTP_400_BAD_REQUEST)

        doc = serializer.save(uploaded_by=request.user if request.user.is_authenticated else None)
        if upload is not None:
            path = default_storage.save(f'documents/{get_valid_filename(upload.name)}', upload)
            doc.blob_url = f'/media/{path}'
            doc.save(update_fields=['blob_url'])
        return Response(self.get_serializer(doc).data, status=status.HTTP_201_CREATED)

    def perform_destroy(self, instance):
        if role_name(self.request.user) not in ('Admin', 'Manager'):
            raise PermissionDenied('Only Admin and Manager can delete project documents.')
        # drop the uploaded bytes when the row points at local MEDIA storage
        blob = instance.blob_url or ''
        if blob.startswith('/media/'):
            default_storage.delete(blob[len('/media/'):])
        instance.delete()


class BudgetViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Budget.objects.select_related('project', 'approved_by').prefetch_related(
        'department_allocations__department', 'expenses__department', 'expenses__logged_by')
    serializer_class = s.BudgetSerializer
    permission_classes = PERMISSION

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(project__in=scope)
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(project_id=pid) if pid else qs.none()
        return qs


class ExtraFundsRequestViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = ExtraFundsRequest.objects.select_related(
        'budget__project', 'department', 'requested_by', 'reviewed_by')
    serializer_class = s.ExtraFundsRequestSerializer
    permission_classes = PERMISSION

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(budget__project__in=scope)
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(budget__project_id=pid) if pid else qs.none()
        return qs

    # ── Create (any internal role may request; Client cannot) ─────────────
    def create(self, request, *args, **kwargs):
        if role_name(request.user) is None or role_name(request.user) == 'Client':
            return Response({'detail': 'Clients cannot request funds.'},
                            status=status.HTTP_403_FORBIDDEN)
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        obj = serializer.save(requested_by=request.user)
        from django.utils import timezone
        budget = obj.budget
        CostHistory.objects.create(
            project=budget.project, budget=budget, department=obj.department,
            event_type=CostHistory.EventType.EXTRA_FUNDS_REQUESTED,
            reference_id=str(obj.id), amount=obj.requested_amount,
            currency=getattr(obj, 'currency', None) or budget.currency or 'INR',
            actor=request.user if request.user.is_authenticated else None,
            notes=(obj.justification or '')[:500],
            recorded_at=timezone.now(),
        )
        actor_id = request.user.id if request.user.is_authenticated else None
        recipients = [r for r in [budget.project.manager_id] if r and r != actor_id]
        notify(recipients, 'Extra funds requested', f'{budget.project.project_code} - INR {obj.requested_amount} requested.', project=budget.project, link_url='/budget', category=Notification.Category.BUDGET)
        return Response(s.ExtraFundsRequestSerializer(obj).data, status=status.HTTP_201_CREATED)

    # ── Approve / Reject (Admin & Manager only) ────────────────────────────
    def _decide(self, request, decision):
        if role_name(request.user) not in ('Admin', 'Manager'):
            return Response({'detail': 'Only Admin and Manager can review fund requests.'},
                            status=status.HTTP_403_FORBIDDEN)
        obj = self.get_object()
        if obj.status != ExtraFundsRequest.Status.PENDING:
            return Response({'detail': f'Request already {obj.status.lower()}.'},
                            status=status.HTTP_400_BAD_REQUEST)
        from django.utils import timezone
        obj.status = decision
        obj.reviewed_by = request.user if request.user.is_authenticated else None
        obj.review_note = str(request.data.get('review_note') or '')[:1000] or None
        obj.reviewed_at = timezone.now()
        obj.save(update_fields=['status', 'reviewed_by', 'review_note', 'reviewed_at'])
        budget = obj.budget
        # An approved request is an add-on: it raises the project's budget.
        if decision == ExtraFundsRequest.Status.APPROVED:
            budget.total_amount = (budget.total_amount or 0) + obj.requested_amount
            budget.save(update_fields=['total_amount'])
        # Cost history (exact timestamp + actor)
        CostHistory.objects.create(
            project=budget.project,
            budget=budget,
            department=obj.department,
            event_type=CostHistory.EventType.EXTRA_FUNDS_APPROVED if decision == ExtraFundsRequest.Status.APPROVED else CostHistory.EventType.EXTRA_FUNDS_REJECTED,
            reference_id=str(obj.id),
            amount=obj.requested_amount,
            currency=getattr(obj, 'currency', None) or budget.currency or 'INR',
            actor=request.user if request.user.is_authenticated else None,
            notes=obj.review_note,
            recorded_at=obj.reviewed_at,
        )
        # Notify requester (and manager) of the decision.
        actor_id = request.user.id if request.user.is_authenticated else None
        recipients = [r for r in [obj.requested_by_id, budget.project.manager_id] if r and r != actor_id]
        notify(
            recipients,
            f'Extra funds {decision.lower()}',
            f'{budget.project.project_code} - ₹{obj.requested_amount} request was {decision.lower()}.',
            project=budget.project,
            link_url='/budget',
            category=Notification.Category.BUDGET,
        )
        return Response(s.ExtraFundsRequestSerializer(obj).data)

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        return self._decide(request, ExtraFundsRequest.Status.APPROVED)

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        return self._decide(request, ExtraFundsRequest.Status.REJECTED)


class ExpenseViewSet(viewsets.ModelViewSet):
    """Log real expenses against a project budget (Admin / Manager only)."""

    queryset = Expense.objects.select_related('budget__project', 'department', 'logged_by')
    serializer_class = s.ExpenseSerializer
    permission_classes = PERMISSION
    http_method_names = ['get', 'post', 'head', 'options']

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(budget__project__in=scope)
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(budget__project_id=pid) if pid else qs.none()
        return qs

    def create(self, request, *args, **kwargs):
        if role_name(request.user) not in ('Admin', 'Manager'):
            return Response({'detail': 'Only Admin and Manager can log expenses.'},
                            status=status.HTTP_403_FORBIDDEN)
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        expense = serializer.save(logged_by=request.user)
        # keep the budget's running spend honest
        budget = expense.budget
        budget.spent_amount = (budget.spent_amount or 0) + expense.amount
        budget.save(update_fields=['spent_amount'])
        from django.utils import timezone
        CostHistory.objects.create(
            project=budget.project, budget=budget, department=expense.department,
            event_type=CostHistory.EventType.EXPENSE_LOGGED,
            reference_id=str(expense.id), amount=expense.amount,
            currency=getattr(expense, 'currency', None) or budget.currency or 'INR',
            actor=request.user if request.user.is_authenticated else None,
            notes=(expense.description or '')[:500],
            recorded_at=timezone.now(),
        )
        return Response(self.get_serializer(expense).data, status=status.HTTP_201_CREATED)


class ResourceAllocationViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = ResourceAllocation.objects.select_related('project', 'user', 'department')
    serializer_class = s.ResourceAllocationSerializer
    permission_classes = PERMISSION

    def get_queryset(self):
        qs = super().get_queryset()
        role = role_name(self.request.user)
        if role == 'Client':
            return qs.none()  # Team module: 'No' access for Client
        if role is not None and role != 'Admin':
            scope = scoped_projects_for(self.request.user)
            q = Q(user=self.request.user)
            if scope is not None:
                q |= Q(project__in=scope)
            qs = qs.filter(q).distinct()
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(project_id=pid) if pid else qs.none()
        user = self.request.query_params.get('user')
        if user:
            qs = qs.filter(user_id=user)
        return qs


class MilestoneViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Milestone.objects.select_related('project')
    serializer_class = s.MilestoneSerializer
    permission_classes = PERMISSION

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(project__in=scope)
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(project_id=pid) if pid else qs.none()
        return qs


class TaskViewSet(viewsets.ModelViewSet):
    """Reads follow the caller's multi-project scope; writes follow CanWriteTasks
    (create/assign → Admin, Manager, Department Head; update also Employee)."""

    queryset = Task.objects.select_related(
        'project', 'milestone', 'department', 'assignee', 'created_by', 'parent_task'
    ).prefetch_related('subtasks')
    serializer_class = s.TaskSerializer
    permission_classes = [CanWriteTasks]

    def get_serializer_class(self):
        if self.action == 'create':
            return s.TaskCreateSerializer
        return s.TaskSerializer

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        role = role_name(user)
        if role is not None and role != 'Admin':
            scope = scoped_projects_for(user)
            q = Q()
            if scope is not None:
                q |= Q(project__in=scope)
            if role in ('Manager', 'Department Head', 'Employee'):
                q |= Q(assignee=user)
            if role == 'Department Head' and user.department_id:
                q |= Q(department=user.department)
            if q:
                qs = qs.filter(q).distinct()
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(project_id=pid) if pid else qs.none()
        assignee = self.request.query_params.get('assignee')
        if assignee:
            qs = qs.filter(assignee_id=assignee)
        return qs

    def perform_create(self, serializer):
        user = self.request.user if self.request.user.is_authenticated else None
        task = serializer.save(created_by=user)
        log_task_activity(task, user, 'created', f'Task created ({task.status})')

    def perform_update(self, serializer):
        # Employee ('Update' access) may only touch tasks assigned to them.
        user = self.request.user
        if role_name(user) == 'Employee' and serializer.instance.assignee_id != user.id:
            raise PermissionDenied('Employees may only update tasks assigned to them.')

        instance = serializer.instance
        new_status = serializer.validated_data.get('status')
        # A task may only reach Completed through POST /api/tasks/<id>/complete/
        # with a mandatory completion report + valid Git commit id.
        if (new_status and new_status != instance.status
                and new_status == Task.Status.COMPLETED
                and not instance.completion_reports.exists()):
            raise ValidationError(
                'A completion report with a valid Git commit id (7–40 chars) is required '
                'before a task can be marked Completed — POST /api/tasks/<id>/complete/.'
            )

        old_status = instance.status
        old_progress = instance.progress_pct
        old_due = instance.due_date
        old_assignee = instance.assignee_id
        task = serializer.save()

        # End-to-end notification on status change
        if new_status and new_status != old_status:
            actor = user.id if user.is_authenticated else None
            recipients = [r for r in (task.assignee_id, task.project.manager_id, task.created_by_id)
                          if r and r != actor]
            notify(
                recipients,
                'Task status updated',
                f'{task.task_code} — {task.title} moved from {old_status} to {new_status}.',
                project=task.project,
                link_url='/task',
                category=Notification.Category.TASK,
            )
            log_task_activity(task, user, 'status_changed', f'{old_status} -> {new_status}')

        if task.progress_pct != old_progress:
            log_task_activity(task, user, 'progress_updated', f'{old_progress}% -> {task.progress_pct}%')

        if task.due_date != old_due:
            log_task_activity(task, user, 'due_date_changed', f'{old_due or "None"} -> {task.due_date or "None"}')

        if task.assignee_id != old_assignee:
            old_name = User.objects.filter(id=old_assignee).values_list('full_name', flat=True).first() if old_assignee else 'Unassigned'
            new_name = task.assignee.full_name if task.assignee else 'Unassigned'
            if old_name != new_name:
                log_task_activity(task, user, 'assignee_changed', f'{old_name} -> {new_name}')

    # ── Comments: GET/POST /api/tasks/<id>/comments/ ────────────────────────
    @action(detail=True, methods=['get', 'post'], url_path='comments')
    def comments(self, request, pk=None):
        task = self.get_object()

        if request.method == 'GET':
            rows = task.comments.select_related('author', 'author__role')
            return Response(s.TaskCommentSerializer(rows, many=True).data)

        # Posting a comment is an internal-role action (Client = View only).
        if role_name(request.user) not in ('Admin', 'Manager', 'Department Head', 'Team Lead', 'Employee'):
            raise PermissionDenied('Your role cannot post comments on tasks.')

        serializer = s.TaskCommentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        comment = serializer.save(
            task=task,
            author=request.user if request.user.is_authenticated else None,
        )

        actor = request.user.id if request.user.is_authenticated else None
        actor_name = request.user.full_name if actor else 'Someone'
        recipients = [r for r in (task.assignee_id, task.project.manager_id)
                      if r and r != actor]
        notify(
            recipients,
            'New comment on task',
            f'{actor_name} commented on {task.task_code} — {task.title}: '
            f'{comment.body[:140]}',
            project=task.project,
            link_url='/task',
            category=Notification.Category.TASK,
        )
        log_task_activity(task, request.user, 'comment_posted', comment.body[:200])
        return Response(s.TaskCommentSerializer(comment).data, status=status.HTTP_201_CREATED)

    # ── Completion report: POST /api/tasks/<id>/complete/ ────────────────────
    @action(detail=True, methods=['post'], url_path='complete', parser_classes=[MultiPartParser, FormParser, JSONParser])
    def complete(self, request, pk=None):
        role = role_name(request.user)
        if role in ('Client', None):
            raise PermissionDenied('Your role cannot complete tasks.')
        task = self.get_object()

        # The assigned employee/developer submits; Admin & Manager keep oversight.
        if task.assignee_id != request.user.id and role not in ('Admin', 'Manager'):
            raise PermissionDenied(
                'Only the assigned employee can submit the completion report for this task.'
            )
        if task.status == Task.Status.COMPLETED:
            return Response({'detail': 'Task is already Completed.'}, status=status.HTTP_400_BAD_REQUEST)

        serializer = s.TaskCompletionReportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        report = serializer.save(task=task, submitted_by=request.user)

        task.status = Task.Status.COMPLETED
        task.save(update_fields=['status'])  # post_save -> completion_percentage refresh
        log_task_activity(task, request.user, 'completed', f'Completion report submitted (commit {report.git_commit_id})')

        actor = request.user.id
        recipients = [r for r in (task.project.manager_id, task.created_by_id, task.assignee_id)
                      if r and r != actor]
        notify(
            recipients,
            'Task completed',
            f'{task.task_code} — {task.title} was marked Completed '
            f'(commit {report.git_commit_id}).',
            project=task.project,
            link_url='/task',
            category=Notification.Category.TASK,
        )

        data = s.TaskSerializer(task).data
        data['completion_report'] = s.TaskCompletionReportSerializer(report).data
        return Response(data, status=status.HTTP_201_CREATED)

    # ── PATCH /api/tasks/<id>/due-date/ — Admin, Manager, Department Head ────
    @action(detail=True, methods=['patch'], url_path='due-date')
    def due_date(self, request, pk=None):
        if role_name(request.user) not in ('Admin', 'Manager', 'Department Head', 'Team Lead'):
            raise PermissionDenied('Only Admin, Manager, Department Head and Team Lead can change a task due date.')

        task = self.get_object()
        new_date = _parse_date(request.data.get('due_date'))
        if new_date is None:
            return Response(
                {'due_date': ['Use the format YYYY-MM-DD (e.g. 2026-12-31).']},
                status=status.HTTP_400_BAD_REQUEST,
            )

        old_date = task.due_date
        task.due_date = new_date
        task.save(update_fields=['due_date'])

        actor = request.user.id
        recipients = [r for r in (task.assignee_id, task.project.manager_id)
                      if r and r != actor]
        notify(
            recipients,
            'Task due date changed',
            f'{task.task_code} — {task.title} due date moved from '
            f'{old_date or "unset"} to {new_date}.',
            project=task.project,
            link_url='/task',
            category=Notification.Category.TASK,
        )
        return Response(s.TaskSerializer(task).data)

    # �� PATCH /api/tasks/<id>/progress/ - task holder updates live progress �
    @action(detail=True, methods=['patch'], url_path='progress')
    def progress(self, request, pk=None):
        task = self.get_object()
        user = request.user
        role = role_name(user)
        # Assignee can update own task; Admin/Manager/Dept Head/Team Lead may also.
        if role == 'Employee' and task.assignee_id != user.id:
            raise PermissionDenied('Only the assigned task holder can update this task progress.')
        if role not in ('Admin', 'Manager', 'Department Head', 'Team Lead', 'Employee'):
            raise PermissionDenied('Your role cannot update task progress.')
        try:
            pct = int(request.data.get('progress_pct'))
        except (TypeError, ValueError):
            return Response({'progress_pct': ['Provide an integer 0-100.']}, status=status.HTTP_400_BAD_REQUEST)
        if pct < 0 or pct > 100:
            return Response({'progress_pct': ['Progress must be between 0 and 100.']}, status=status.HTTP_400_BAD_REQUEST)
        old = task.progress_pct
        task.progress_pct = pct
        task.save(update_fields=['progress_pct'])
        if old != pct:
            log_task_activity(task, user, 'progress_updated', f'{old}% -> {pct}%')
        return Response(s.TaskSerializer(task).data)

    # �� POST /api/tasks/<id>/transfer/ - Admin/Manager/Dept Head only �������
    @action(detail=True, methods=['patch', 'post'], url_path='transfer')
    def transfer(self, request, pk=None):
        role = role_name(request.user)
        if role not in ('Admin', 'Manager', 'Department Head'):
            raise PermissionDenied('Only Admin, Manager and Department Head can transfer tasks.')
        task = self.get_object()
        assignee_id = request.data.get('assignee')
        if not assignee_id:
            return Response({'assignee': ['Choose an employee to transfer this task to.']}, status=status.HTTP_400_BAD_REQUEST)
        try:
            new_assignee = User.objects.select_related('role').get(pk=assignee_id, is_active=True)
        except User.DoesNotExist:
            return Response({'assignee': ['Selected user was not found.']}, status=status.HTTP_400_BAD_REQUEST)
        if role_name(new_assignee) == 'Client':
            return Response({'assignee': ['Tasks cannot be assigned to a Client.']}, status=status.HTTP_400_BAD_REQUEST)
        old_assignee = task.assignee
        task.assignee = new_assignee
        if new_assignee.department_id and not task.department_id:
            task.department = new_assignee.department
        task.save(update_fields=['assignee', 'department'])
        actor_name = request.user.full_name if request.user.is_authenticated else 'Someone'
        log_task_activity(task, request.user, 'transferred', f'From {old_assignee.full_name if old_assignee else "Unassigned"} to {new_assignee.full_name} by {actor_name}')
        recipients = [r for r in [old_assignee.id if old_assignee else None, new_assignee.id, task.project.manager_id] if r and r != getattr(request.user,'id',None)]
        notify(recipients, 'Task transferred', f'{task.task_code} - {task.title} was transferred to {new_assignee.full_name}.', project=task.project, link_url='/task', category=Notification.Category.TASK)
        return Response(s.TaskSerializer(task).data)

    # �� GET /api/tasks/<id>/activity/ - DB-backed activity history ����������
    @action(detail=True, methods=['get'], url_path='activity')
    def activity(self, request, pk=None):
        task = self.get_object()
        rows = task.activity_logs.select_related('actor').order_by('-created_at')[:100]
        data = [{
            'id': r.id,
            'action': r.action,
            'details': r.details,
            'actor_name': r.actor.full_name if r.actor else 'System',
            'created_at': r.created_at,
        } for r in rows]
        return Response(data)


class TaskAttachmentViewSet(viewsets.ModelViewSet):
    """Attachments panel — GET/POST/DELETE /api/task-attachments/?task=<id>.

    POST is multipart/form-data with a `file` part (≤10 MB); the bytes are
    stored under MEDIA_ROOT and served back at /media/… .
    """

    queryset = TaskAttachment.objects.select_related('task', 'uploaded_by')
    serializer_class = s.TaskAttachmentSerializer
    permission_classes = PERMISSION
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    http_method_names = ['get', 'post', 'delete', 'head', 'options']

    INTERNAL = ('Admin', 'Manager', 'Department Head', 'Team Lead', 'Employee')

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(task__project__in=scope)
        task = self.request.query_params.get('task')
        if task:
            qs = qs.filter(task_id=task)
        return qs

    def create(self, request, *args, **kwargs):
        if role_name(request.user) not in self.INTERNAL:
            return Response({'detail': 'Your role cannot attach files to tasks.'},
                            status=status.HTTP_403_FORBIDDEN)
        upload = request.FILES.get('file')
        if upload is None:
            return Response({'file': ['Choose a file to attach.']}, status=status.HTTP_400_BAD_REQUEST)
        if upload.size > 10 * 1024 * 1024:
            return Response({'file': ['Files are limited to 10 MB.']}, status=status.HTTP_400_BAD_REQUEST)

        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        attachment = serializer.save(
            uploaded_by=request.user if request.user.is_authenticated else None,
            original_name=upload.name,
            content_type=upload.content_type or '',
            size_bytes=upload.size,
        )
        log_task_activity(attachment.task, request.user, 'attachment_added', attachment.original_name)
        return Response(self.get_serializer(attachment).data, status=status.HTTP_201_CREATED)

    def perform_destroy(self, instance):
        if role_name(self.request.user) not in self.INTERNAL:
            raise PermissionDenied('Your role cannot remove task attachments.')
        log_task_activity(instance.task, self.request.user, 'attachment_removed', instance.original_name)
        instance.file.delete(save=False)
        instance.delete()


class TaskDependencyViewSet(viewsets.ModelViewSet):
    """Dependencies panel — GET/POST/DELETE /api/task-dependencies/?task=<id>."""

    queryset = TaskDependency.objects.select_related('task', 'depends_on_task')
    serializer_class = s.TaskDependencySerializer
    permission_classes = PERMISSION
    http_method_names = ['get', 'post', 'delete', 'head', 'options']

    INTERNAL = ('Admin', 'Manager', 'Department Head', 'Team Lead', 'Employee')

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(task__project__in=scope)
        task = self.request.query_params.get('task')
        if task:
            qs = qs.filter(task_id=task)
        return qs

    def create(self, request, *args, **kwargs):
        if role_name(request.user) not in self.INTERNAL:
            return Response({'detail': 'Your role cannot change task dependencies.'},
                            status=status.HTTP_403_FORBIDDEN)
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        task = serializer.validated_data['task']
        blocker = serializer.validated_data['depends_on_task']
        if task.project_id != blocker.project_id:
            return Response(
                {'depends_on_task': ['A dependency must be a task in the same project.']},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if TaskDependency.objects.filter(task=task, depends_on_task=blocker).exists():
            return Response(
                {'depends_on_task': ['That dependency is already recorded.']},
                status=status.HTTP_400_BAD_REQUEST,
            )
        instance = serializer.save()
        log_task_activity(task, request.user, 'dependency_added', f'Depends on {blocker.task_code}')
        return Response(self.get_serializer(instance).data, status=status.HTTP_201_CREATED)

    def perform_destroy(self, instance):
        if role_name(self.request.user) not in self.INTERNAL:
            raise PermissionDenied('Your role cannot change task dependencies.')
        task = instance.task
        blocker = instance.depends_on_task
        log_task_activity(task, self.request.user, 'dependency_removed', f'Removed dependency on {blocker.task_code}')
        instance.delete()


class DailyUpdateViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = DailyUpdate.objects.select_related('project', 'task', 'author')
    serializer_class = s.DailyUpdateSerializer
    permission_classes = PERMISSION


class TestCaseViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = TestCase.objects.select_related('project', 'task', 'created_by')
    serializer_class = s.TestCaseSerializer
    permission_classes = PERMISSION


class BugReportViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = BugReport.objects.select_related('project', 'test_case', 'reporter', 'assignee')
    serializer_class = s.BugReportSerializer
    permission_classes = PERMISSION


class DeploymentViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Deployment.objects.select_related('project', 'deployed_by', 'approved_by')
    serializer_class = s.DeploymentSerializer
    permission_classes = PERMISSION


class IncidentViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Incident.objects.select_related('project', 'deployment', 'reported_by')
    serializer_class = s.IncidentSerializer
    permission_classes = PERMISSION


def notify(recipients, title, body, project=None, link_url='/notifications', category=None):
    """Create notifications_notification rows for each recipient (deduped,
    skips the actor-less/anonymous case and self-notifications)."""
    seen = set()
    for recipient in recipients:
        if recipient is None:
            continue
        rid = getattr(recipient, 'id', recipient)
        if rid is None or rid in seen:
            continue
        seen.add(rid)
        Notification.objects.create(
            recipient_id=rid,
            project=project,
            category=category or Notification.Category.SYSTEM,
            title=title,
            body=body,
            link_url=link_url,
        )


def log_task_activity(task, actor, action, details=''):
    """Persist a TaskActivity row (best-effort; actor may be anonymous)."""
    try:
        TaskActivity.objects.create(
            task=task,
            actor=actor if getattr(actor, 'is_authenticated', False) else None,
            action=action,
            details=details or '',
        )
    except Exception:
        # Activity logging must never block the main action.
        pass


class NotificationViewSet(viewsets.ModelViewSet):
    """Notification Center feed (?mine=true) + mark-as-read endpoints.

    Reads are scoped to the caller's own notifications; writes only touch the
    caller's own rows (mark read / unread / mark all read).
    """

    queryset = Notification.objects.all()
    serializer_class = s.NotificationSerializer
    permission_classes = [IsAuthenticated]
    http_method_names = ['get', 'post', 'patch', 'head', 'options']

    def get_queryset(self):
        qs = Notification.objects.filter(recipient=self.request.user)
        if self.request.query_params.get('all') in ('true', '1') and role_name(self.request.user) == 'Admin':
            qs = Notification.objects.all()
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(project_id=pid) if pid else qs.none()
        return qs.select_related('project')

    def perform_update(self, serializer):
        # Only the recipient may flip their own read state.
        if serializer.instance.recipient_id != self.request.user.id:
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied('You may only update your own notifications.')
        serializer.save()

    @action(detail=True, methods=['post'], url_path='mark-read')
    def mark_read(self, request, pk=None):
        notification = self.get_object()
        is_read = bool(request.data.get('is_read', True))
        Notification.objects.filter(pk=notification.pk, recipient=request.user).update(is_read=is_read)
        notification.refresh_from_db()
        return Response(s.NotificationSerializer(notification).data)

    @action(detail=False, methods=['post'], url_path='mark-all-read')
    def mark_all_read(self, request):
        updated = Notification.objects.filter(
            recipient=request.user, is_read=False,
        ).update(is_read=True)
        return Response({'marked_read': updated})


class SavedReportViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = SavedReport.objects.select_related('project', 'generated_by')
    serializer_class = s.SavedReportSerializer
    permission_classes = PERMISSION
