"""Read-only viewsets + auth/stats endpoints for the React frontend.

Write endpoints (project creation, task assignment) enforce the RBAC matrix:
POST /api/projects/ is Admin+Manager only, task writes are role-scoped, and
every internal role receives a multi-project scope via /api/my-projects/.
"""
from django.core.files.storage import default_storage
from django.conf import settings
from django.db.models import Q, Count, Sum
from django.utils.text import get_valid_filename
from rest_framework import mixins, status, viewsets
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


class CanManageTeam(BasePermission):
    """Add/remove members of a project team → Admin & Manager.

    Reads stay open (AllowAny demo path, queryset-scoped as before). Writes:
    a Manager is additionally scope-checked to the projects they manage or are
    allocated to — on POST via the payload's `project`, on DELETE through the
    view's `get_queryset()` (out-of-scope rows are simply not visible → 404).
    """

    message = 'Only Admin and Manager can change a project team.'

    def has_permission(self, request, view):
        if request.method in SAFE_METHODS:
            return True
        role = role_name(request.user)
        if role not in ('Admin', 'Manager'):
            return False
        if role == 'Manager' and request.method == 'POST':
            pid = project_pk_param(request.data.get('project'))
            if pid is None:
                return True  # missing/garbage project → the serializer 400s
            return scoped_projects_for(request.user).filter(pk=pid).exists()
        return True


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
        # Settings item 6: profile photo (null → initials fallback) + live status
        'avatar_url': (
            settings.MEDIA_URL + user.avatar_blob_path.lstrip('/')
            if user.avatar_blob_path else None
        ),
        'availability': user.availability,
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


class MeStatusView(APIView):
    """PATCH /api/accounts/me/status/ — self availability flag (A: live part).

    Persists accounts_user.availability; attendance rows are recorded
    separately through /api/accounts/me/attendance/.
    """

    permission_classes = [IsAuthenticated]

    def patch(self, request):
        value = request.data.get('availability')
        if value not in dict(User.AVAILABILITY_CHOICES):
            return Response(
                {'availability': [f'Choose one of: {", ".join(v for v, _ in User.AVAILABILITY_CHOICES)}.']},
                status=status.HTTP_400_BAD_REQUEST,
            )
        request.user.availability = value
        request.user.save(update_fields=['availability'])
        return Response({'id': str(request.user.id), 'availability': request.user.availability})


class MeSettingsView(APIView):
    """GET/PATCH /api/accounts/me/settings/ — per-user preferences (item 6).

    Quiet Hours window, Auto-DND-while-in-meeting and the role-based
    notification event toggles (accounts_userpreferences). GET returns the
    caller's role catalog with defaults merged in; PATCH persists only keys
    inside that catalog plus the quiet-hours/DND/availability fields.
    """

    permission_classes = [IsAuthenticated]

    def get(self, request):
        from accounts.prefs import prefs_payload
        return Response(prefs_payload(request.user))

    def patch(self, request):
        from datetime import datetime as _dt

        from accounts.models import UserPreferences
        from accounts.prefs import ROLE_EVENTS, prefs_payload

        user = request.user
        prefs, _ = UserPreferences.objects.get_or_create(user=user)
        data = request.data or {}
        errors = {}

        if 'quiet_hours_enabled' in data:
            prefs.quiet_hours_enabled = bool(data['quiet_hours_enabled'])
        if 'dnd_in_meeting' in data:
            prefs.dnd_in_meeting = bool(data['dnd_in_meeting'])
        for field in ('quiet_hours_start', 'quiet_hours_end'):
            if field in data and data[field] not in (None, ''):
                try:
                    setattr(prefs, field, _dt.strptime(str(data[field]).strip(), '%H:%M').time())
                except ValueError:
                    errors[field] = ['Use the format HH:MM (e.g. 22:00).']
        if 'event_preferences' in data and isinstance(data['event_preferences'], dict):
            role = user.role.name if user.role_id else None
            allowed = {k for k, _ in ROLE_EVENTS.get(role, [])}
            merged = dict(prefs.event_preferences)
            for key, value in data['event_preferences'].items():
                if key in allowed:
                    merged[key] = bool(value)
            prefs.event_preferences = merged
        if 'availability' in data:
            value = data['availability']
            if value not in dict(User.AVAILABILITY_CHOICES):
                errors['availability'] = [
                    f'Choose one of: {", ".join(v for v, _ in User.AVAILABILITY_CHOICES)}.'
                ]
            else:
                user.availability = value
                user.save(update_fields=['availability'])
        if errors:
            return Response(errors, status=status.HTTP_400_BAD_REQUEST)
        prefs.save()
        return Response(prefs_payload(user))


class MeAvatarView(APIView):
    """POST (multipart `avatar`) / DELETE /api/accounts/me/avatar/ — profile
    photo (item 6). Bytes land in MEDIA_ROOT/avatars/; the previous file is
    removed and `avatar_url` comes back so the SPA can refresh the top bar,
    sidebar, Team Details and Comments immediately. DELETE → initials fallback.
    """

    permission_classes = [IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    ALLOWED_EXT = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'}
    MAX_BYTES = 2 * 1024 * 1024

    def post(self, request):
        import os as _os
        import uuid as _uuid

        upload = request.FILES.get('avatar')
        if upload is None:
            return Response({'avatar': ['Choose an image file.']}, status=status.HTTP_400_BAD_REQUEST)
        ext = _os.path.splitext(upload.name)[1].lower()
        if ext not in self.ALLOWED_EXT:
            return Response({'avatar': ['Use a PNG, JPG, GIF, WEBP or SVG image.']},
                            status=status.HTTP_400_BAD_REQUEST)
        if upload.size > self.MAX_BYTES:
            return Response({'avatar': ['Images are limited to 2 MB.']},
                            status=status.HTTP_400_BAD_REQUEST)

        path = default_storage.save(f'avatars/{_uuid.uuid4().hex}{ext}', upload)
        old = request.user.avatar_blob_path
        request.user.avatar_blob_path = path
        request.user.save(update_fields=['avatar_blob_path'])
        if old:
            try:
                default_storage.delete(old.lstrip('/'))
            except Exception:
                pass
        _audit(request.user, 'avatar_updated', 'accounts_user', str(request.user.id), {}, request)
        return Response({'avatar_url': settings.MEDIA_URL + path,
                         'user': user_profile(request.user)})

    def delete(self, request):
        old = request.user.avatar_blob_path
        request.user.avatar_blob_path = None
        request.user.save(update_fields=['avatar_blob_path'])
        if old:
            try:
                default_storage.delete(old.lstrip('/'))
            except Exception:
                pass
        _audit(request.user, 'avatar_removed', 'accounts_user', str(request.user.id), {}, request)
        return Response({'avatar_url': None, 'user': user_profile(request.user)})


class MePasswordView(APIView):
    """PATCH /api/accounts/me/password/ — self-service password change (ALL roles).

    Body: {current_password, new_password}. The current password must match,
    the new one is 8–128 chars (same rule as admin user creation) and must
    differ from the current one. The DRF token is independent of the password
    hash, so the session stays valid — no forced logout. Audit-logged.
    """

    permission_classes = [IsAuthenticated]

    def patch(self, request):
        current = request.data.get('current_password') or ''
        new = request.data.get('new_password') or ''
        if not current or not new:
            return Response({'detail': 'Current and new password are required.'},
                            status=status.HTTP_400_BAD_REQUEST)
        if not request.user.check_password(current):
            return Response({'current_password': ['Current password is incorrect.']},
                            status=status.HTTP_400_BAD_REQUEST)
        if len(new) < 8 or len(new) > 128:
            return Response({'new_password': ['Password must be 8–128 characters.']},
                            status=status.HTTP_400_BAD_REQUEST)
        if new == current:
            return Response({'new_password': ['New password must differ from the current one.']},
                            status=status.HTTP_400_BAD_REQUEST)
        request.user.set_password(new)
        request.user.save(update_fields=['password'])
        _audit(request.user, 'password_changed', 'accounts_user', str(request.user.id), {}, request)
        return Response({'detail': 'Password updated.'})


class MeAttendanceView(APIView):
    """GET/POST /api/accounts/me/attendance/ — today's self check-in/out log.

    POST body: {status?, notes?, action: 'in'|'out'} — upserts the row for
    today (UNIQUE user+date) and stamps check_in_time / check_out_time.
    """

    permission_classes = [IsAuthenticated]

    def get(self, request):
        rows = Attendance.objects.filter(user=request.user).order_by('-date')[:60]
        return Response(s.AttendanceSerializer(rows, many=True).data)

    def post(self, request):
        from django.utils import timezone

        today = timezone.localdate()
        action = str(request.data.get('action') or 'in').lower()
        status_value = request.data.get('status') or Attendance.Status.PRESENT
        if status_value not in dict(Attendance.Status.choices):
            return Response(
                {'status': [f'Choose one of: {", ".join(v for v, _ in Attendance.Status.choices)}.']},
                status=status.HTTP_400_BAD_REQUEST,
            )
        notes = str(request.data.get('notes') or '').strip() or None

        row, created = Attendance.objects.get_or_create(
            user=request.user, date=today,
            defaults={'status': status_value, 'notes': notes},
        )
        now = timezone.now()
        if action == 'out':
            if row.check_out_time:
                return Response({'detail': 'You already checked out today.'},
                                status=status.HTTP_400_BAD_REQUEST)
            row.check_out_time = now
            update_fields = ['check_out_time']
        else:
            if row.check_in_time is None and not created:
                row.check_in_time = now
                update_fields = ['check_in_time']
            elif created and row.check_in_time is None:
                row.check_in_time = now
                update_fields = ['check_in_time']
            else:
                update_fields = []
            if status_value != row.status:
                row.status = status_value
                update_fields.append('status')
            if notes is not None and notes != row.notes:
                row.notes = notes
                update_fields.append('notes')
        if update_fields:
            row.save(update_fields=update_fields)
        return Response(s.AttendanceSerializer(row).data,
                        status=status.HTTP_200_OK if not created else status.HTTP_201_CREATED)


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
        # The internal directory (emails, employee codes, availability,
        # performance metrics) is for staff only. Clients and anonymous
        # callers get 403 — the one client-facing consumer of /users/
        # (Reports "Employee performance" tab) is internalOnly and is never
        # rendered for Clients.
        caller = self.request.user
        if not caller.is_authenticated or role_name(caller) == 'Client':
            raise PermissionDenied('The internal user directory is not available for this role.')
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
    the caller's multi-project matrix.

    POST accepts JSON or multipart/form-data (item 5): multipart adds the
    repeated `requirements_files` field (PDF/DOCX/TXT/…), stored under
    MEDIA_ROOT and persisted as projects_projectdocument rows with
    doc_type='Requirement' + projects_project.requirements_doc_blob.
    """

    queryset = Project.objects.select_related('manager', 'client').prefetch_related(
        'project_departments__department', 'budgets')
    serializer_class = s.ProjectListSerializer
    permission_classes = [CanWriteProjects]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    # Nested wizard fields arrive as JSON strings when posted multipart.
    NESTED_JSON_FIELDS = ('department_ids', 'allocations', 'budget',
                          'milestones', 'tasks')
    REQUIREMENT_EXTS = {'.pdf', '.doc', '.docx', '.txt', '.rtf', '.md',
                        '.csv', '.xls', '.xlsx', '.ppt', '.pptx', '.odt'}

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
        import json as _json

        data = request.data
        if request.content_type and 'multipart' in request.content_type:
            data = request.data.copy()  # QueryDict → mutable
            for key in self.NESTED_JSON_FIELDS:
                raw = data.get(key)
                if isinstance(raw, str) and raw.strip()[:1] in ('[', '{'):
                    try:
                        parsed = _json.loads(raw)
                    except ValueError:
                        continue  # let the serializer raise its own 400
                    if hasattr(data, 'setlist'):
                        # QueryDict stores every key as a list: DRF's HTML
                        # input path reads many=True fields via getlist(), so
                        # the parsed list must become the list itself (not be
                        # wrapped again by __setitem__).
                        data.setlist(key, parsed if isinstance(parsed, list) else [parsed])
                    else:
                        data[key] = parsed

        serializer = self.get_serializer(data=data)
        serializer.is_valid(raise_exception=True)
        project = serializer.save()

        # ── Requirement document attachments (item 5) ───────────────────────
        req_files = request.FILES.getlist('requirements_files')
        if not req_files:
            req_files = request.FILES.getlist('requirements_doc')
        saved_urls = []
        for f in req_files:
            ext = (f.name or '').rsplit('.', 1)
            ext = f'.{ext[-1].lower()}' if len(ext) == 2 else ''
            if ext not in self.REQUIREMENT_EXTS:
                serializer.warnings.append(f'{f.name}: unsupported file type — skipped.')
                continue
            if f.size > 10 * 1024 * 1024:
                serializer.warnings.append(f'{f.name}: larger than 10 MB — skipped.')
                continue
            path = default_storage.save(
                f'project_requirements/{project.id}/{get_valid_filename(f.name)}', f)
            ProjectDocument.objects.create(
                project=project,
                uploaded_by=request.user,
                title=get_valid_filename(f.name)[:200],
                doc_type=ProjectDocument.DocType.REQUIREMENT,
                blob_url=f'/media/{path}',
            )
            saved_urls.append(f'/media/{path}')
        if saved_urls:
            project.requirements_doc_blob = ';'.join(saved_urls)[:500]
            project.save(update_fields=['requirements_doc_blob'])

        data_out = s.ProjectListSerializer(project, context=self.get_serializer_context()).data
        return Response(
            {'project': data_out, 'warnings': serializer.warnings},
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


class ResourceAllocationViewSet(mixins.CreateModelMixin, mixins.DestroyModelMixin,
                                viewsets.ReadOnlyModelViewSet):
    """GET stays open (scope-filtered, unchanged); POST/DELETE manage a
    project's team after creation — Admin & Manager only (CanManageTeam).
    Stored workload_pct / departments_involved refresh via the
    resources/signals.py receivers on every create/delete."""

    queryset = ResourceAllocation.objects.select_related('project', 'user', 'department')
    serializer_class = s.ResourceAllocationSerializer
    permission_classes = [CanManageTeam]

    def get_serializer_class(self):
        if self.action == 'create':
            return s.ResourceAllocationWriteSerializer
        return s.ResourceAllocationSerializer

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
            # you can always see tasks you created — creation is role-based
            # (not scope-based), so without this a Department Head creating on
            # a foreign project would 404 on their own task immediately after
            q |= Q(created_by=user)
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

    def retrieve(self, request, *args, **kwargs):
        """GET /api/tasks/<id>/ — task detail + latest completion report.

        The report carries the commit SHA and the clickable `git_commit_url`
        permalink (item 4b) so the Completion Report card can render the link
        without a second round-trip.
        """
        response = super().retrieve(request, *args, **kwargs)
        report = self.get_object().completion_reports.first()
        response.data['completion_report'] = (
            s.TaskCompletionReportSerializer(report, context=self.get_serializer_context()).data
            if report else None
        )
        return response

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
                link_url=f'/tasks/{task.id}',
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
            # reassignment through PATCH mirrors transfer: the new holder is told
            actor = user.id if user.is_authenticated else None
            if task.assignee_id and task.assignee_id != actor:
                notify(
                    [task.assignee_id], 'Task assigned',
                    f'{task.task_code} — {task.title} was assigned to you.',
                    project=task.project,
                    link_url=f'/tasks/{task.id}',
                    category=Notification.Category.TASK,
                )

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
            link_url=f'/tasks/{task.id}',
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
            link_url=f'/tasks/{task.id}',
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
            link_url=f'/tasks/{task.id}',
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
        except (User.DoesNotExist, ValueError, TypeError):
            # ValueError/TypeError: malformed UUID in the payload (would 500 otherwise)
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
        notify(recipients, 'Task transferred', f'{task.task_code} - {task.title} was transferred to {new_assignee.full_name}.', project=task.project, link_url=f'/tasks/{task.id}', category=Notification.Category.TASK)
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


class TaskActivityLatestView(APIView):
    """GET → the newest task-activity row per project in the caller's scope.

    Powers the "latest activity" line on the Overall Project View cards.
    Scanned newest-first, first row wins per project (one pass, no N+1);
    `scoped_projects_for` applies the same RBAC matrix as every other read.
    """

    permission_classes = [IsAuthenticated]

    def get(self, request):
        scope = scoped_projects_for(request.user)
        qs = (
            TaskActivity.objects
            .select_related('task', 'task__project', 'actor')
            .order_by('-created_at')
        )
        if scope is not None:
            qs = qs.filter(task__project__in=scope)

        seen = set()
        rows = []
        for a in qs.iterator():
            pid = a.task.project_id
            if pid in seen:
                continue
            seen.add(pid)
            rows.append({
                'id': a.id,
                'project': str(pid),
                'task': str(a.task_id),
                'task_code': a.task.task_code,
                'task_title': a.task.title,
                'action': a.action,
                'details': a.details,
                'actor_name': a.actor.full_name if a.actor else 'System',
                'created_at': a.created_at,
            })
        return Response(rows)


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
    skips the actor-less/anonymous case and self-notifications).

    Delivery is gated per recipient by accounts/prefs.py: Quiet Hours, the
    Auto-DND-while-in-meeting flag and the role-based event toggles can
    suppress a row (System category = critical, never quiet/DND-suppressed).
    """
    from accounts.prefs import should_notify

    cat = category or Notification.Category.SYSTEM
    seen = set()
    ids = []
    for recipient in recipients:
        if recipient is None:
            continue
        rid = getattr(recipient, 'id', recipient)
        if rid is None or rid in seen:
            continue
        seen.add(rid)
        ids.append(rid)
    if not ids:
        return
    for user in User.objects.filter(id__in=ids).select_related('role'):
        if not should_notify(user, title, cat):
            continue
        Notification.objects.create(
            recipient=user,
            project=project,
            category=cat,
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


# ── Accounts: attendance history + inline client creation ────────────────
class AttendanceViewSet(viewsets.ReadOnlyModelViewSet):
    """GET /api/attendance/ — own log for internal roles; Admin/Manager/Dept
    Head may pass ?user=<id> to inspect someone else's log."""

    queryset = Attendance.objects.select_related('user')
    serializer_class = s.AttendanceSerializer
    permission_classes = PERMISSION
    http_method_names = ['get', 'head', 'options']

    def get_queryset(self):
        user = self.request.user
        qs = Attendance.objects.select_related('user')
        role = role_name(user)
        target = self.request.query_params.get('user')
        if role in ('Admin', 'Manager', 'Department Head') and target:
            qs = qs.filter(user_id=target)
        else:
            qs = qs.filter(user=user)
        date_from = self.request.query_params.get('from')
        if date_from:
            qs = qs.filter(date__gte=_parse_date(date_from) or date_from)
        return qs[:120]


class NewClientView(APIView):
    """POST /api/clients/ — inline "+ Add New Client" during project creation.

    Creates the accounts_user (Client role) + accounts_clientprofile row.
    Allowed for the roles that can create projects (Admin / Manager) plus
    Department Head (who may also provision a client for their project).
    """

    permission_classes = PERMISSION

    def post(self, request):
        if role_name(request.user) not in ('Admin', 'Manager', 'Department Head'):
            return Response({'detail': 'Your role cannot create client accounts.'},
                            status=status.HTTP_403_FORBIDDEN)
        serializer = s.NewClientInputSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        profile = serializer.save()
        return Response(s.ClientProfileSerializer(profile).data, status=status.HTTP_201_CREATED)


# ── Milestones & deliverables: direct edit vs change requests ────────────
DIRECT_EDIT = ('Admin', 'Manager', 'Department Head')


class ProjectMilestonesView(APIView):
    """GET/POST /api/projects/<id>/milestones/ — direct create for
    Admin / Project Manager / Department Head (C: direct path)."""

    permission_classes = PERMISSION

    def get(self, request, pk):
        project = Project.objects.filter(pk=pk).first()
        if project is None:
            return Response({'detail': 'Project not found.'}, status=status.HTTP_404_NOT_FOUND)
        scope = scoped_projects_for(request.user)
        if scope is not None and not scope.filter(pk=project.pk).exists():
            return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        rows = project.milestones.all()
        return Response(s.MilestoneSerializer(rows, many=True).data)

    def post(self, request, pk):
        if role_name(request.user) not in DIRECT_EDIT:
            return Response(
                {'detail': 'Your role cannot create milestones directly — submit a change request instead.'},
                status=status.HTTP_403_FORBIDDEN)
        project = Project.objects.filter(pk=pk).first()
        if project is None:
            return Response({'detail': 'Project not found.'}, status=status.HTTP_404_NOT_FOUND)
        scope = scoped_projects_for(request.user)
        if scope is not None and not scope.filter(pk=project.pk).exists():
            return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        data = {k: request.data.get(k) for k in ('title', 'description')}
        data['project'] = project.id
        data['description'] = data.get('description') or ''
        if not (data.get('title') or '').strip():
            return Response({'title': ['Milestone title is required.']}, status=status.HTTP_400_BAD_REQUEST)
        data['title'] = data['title'].strip()
        # due_date is NOT NULL on tasks_milestone - fall back to the project's
        # target end date (or ~30 days out) so a blank picker cannot 400.
        from datetime import timedelta
        from django.utils import timezone

        due = request.data.get('due_date')
        data['due_date'] = due or project.target_end_date or (timezone.localdate() + timedelta(days=30))
        serializer = s.MilestoneSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        milestone = serializer.save()
        notify([project.manager_id], 'Milestone created',
               f'{project.project_code} — milestone "{milestone.title}" added.',
               project=project, link_url='/project')
        return Response(s.MilestoneSerializer(milestone).data, status=status.HTTP_201_CREATED)


class ProjectMilestoneDetailView(APIView):
    """PATCH/DELETE /api/projects/<id>/milestones/<mid>/ — direct edit."""

    permission_classes = PERMISSION

    def _get(self, request, pk, mid):
        project = Project.objects.filter(pk=pk).first()
        if project is None:
            return None, Response({'detail': 'Project not found.'}, status=status.HTTP_404_NOT_FOUND)
        scope = scoped_projects_for(request.user)
        if scope is not None and not scope.filter(pk=project.pk).exists():
            return None, Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        milestone = project.milestones.filter(pk=mid).first()
        if milestone is None:
            return None, Response({'detail': 'Milestone not found.'}, status=status.HTTP_404_NOT_FOUND)
        return milestone, None

    def patch(self, request, pk, mid):
        if role_name(request.user) not in DIRECT_EDIT:
            return Response({'detail': 'Your role cannot edit milestones directly — submit a change request instead.'},
                            status=status.HTTP_403_FORBIDDEN)
        milestone, err = self._get(request, pk, mid)
        if err:
            return err
        allowed = {k: request.data.get(k) for k in ('title', 'description', 'due_date', 'is_completed')
                   if k in request.data}
        if 'due_date' in allowed and not allowed['due_date']:
            allowed.pop('due_date')  # never store an empty date on a NOT NULL column
        serializer = s.MilestoneSerializer(milestone, data=allowed, partial=True)
        serializer.is_valid(raise_exception=True)
        updated = serializer.save()
        return Response(s.MilestoneSerializer(updated).data)

    def delete(self, request, pk, mid):
        if role_name(request.user) not in ('Admin', 'Manager'):
            return Response({'detail': 'Only Admin and Manager can delete milestones.'},
                            status=status.HTTP_403_FORBIDDEN)
        milestone, err = self._get(request, pk, mid)
        if err:
            return err
        milestone.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ProjectDeliverablesView(APIView):
    """GET/POST /api/projects/<id>/deliverables/ — deliverables are stored as
    projects_projectdocument rows (doc_type 'Deliverable')."""

    permission_classes = PERMISSION
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get(self, request, pk):
        project = Project.objects.filter(pk=pk).first()
        if project is None:
            return Response({'detail': 'Project not found.'}, status=status.HTTP_404_NOT_FOUND)
        scope = scoped_projects_for(request.user)
        if scope is not None and not scope.filter(pk=project.pk).exists():
            return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        rows = project.documents.all()
        return Response(s.ProjectDocumentSerializer(rows, many=True).data)

    def post(self, request, pk):
        if role_name(request.user) not in DIRECT_EDIT:
            return Response({'detail': 'Your role cannot create deliverables directly — submit a change request instead.'},
                            status=status.HTTP_403_FORBIDDEN)
        project = Project.objects.filter(pk=pk).first()
        if project is None:
            return Response({'detail': 'Project not found.'}, status=status.HTTP_404_NOT_FOUND)
        scope = scoped_projects_for(request.user)
        if scope is not None and not scope.filter(pk=project.pk).exists():
            return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        payload = {k: request.data.get(k) for k in request.data.keys()}
        payload['project'] = project.id
        payload.setdefault('doc_type', 'Deliverable')
        upload = request.FILES.get('file')
        if upload is not None:
            if upload.size > 10 * 1024 * 1024:
                return Response({'file': ['Files are limited to 10 MB.']}, status=status.HTTP_400_BAD_REQUEST)
            payload.setdefault('title', upload.name[:200])
        serializer = s.ProjectDocumentSerializer(data=payload)
        serializer.is_valid(raise_exception=True)
        if not payload.get('blob_url') and upload is None:
            return Response({'blob_url': ['Attach a file or paste a link.']}, status=status.HTTP_400_BAD_REQUEST)
        doc = serializer.save(uploaded_by=request.user if request.user.is_authenticated else None)
        if upload is not None:
            path = default_storage.save(f'documents/{get_valid_filename(upload.name)}', upload)
            doc.blob_url = f'/media/{path}'
            doc.save(update_fields=['blob_url'])
        return Response(s.ProjectDocumentSerializer(doc).data, status=status.HTTP_201_CREATED)


class ProjectDeliverableDetailView(APIView):
    """PATCH/DELETE /api/projects/<id>/deliverables/<did>/."""

    permission_classes = PERMISSION

    def _get(self, request, pk, did):
        project = Project.objects.filter(pk=pk).first()
        if project is None:
            return None, Response({'detail': 'Project not found.'}, status=status.HTTP_404_NOT_FOUND)
        scope = scoped_projects_for(request.user)
        if scope is not None and not scope.filter(pk=project.pk).exists():
            return None, Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        doc = project.documents.filter(pk=did).first()
        if doc is None:
            return None, Response({'detail': 'Deliverable not found.'}, status=status.HTTP_404_NOT_FOUND)
        return doc, None

    def patch(self, request, pk, did):
        if role_name(request.user) not in DIRECT_EDIT:
            return Response({'detail': 'Your role cannot edit deliverables directly — submit a change request instead.'},
                            status=status.HTTP_403_FORBIDDEN)
        doc, err = self._get(request, pk, did)
        if err:
            return err
        allowed = {k: request.data.get(k) for k in ('title', 'doc_type', 'is_client_visible')
                   if k in request.data}
        serializer = s.ProjectDocumentSerializer(doc, data=allowed, partial=True)
        serializer.is_valid(raise_exception=True)
        return Response(s.ProjectDocumentSerializer(serializer.save()).data)

    def delete(self, request, pk, did):
        if role_name(request.user) not in ('Admin', 'Manager'):
            return Response({'detail': 'Only Admin and Manager can delete deliverables.'},
                            status=status.HTTP_403_FORBIDDEN)
        doc, err = self._get(request, pk, did)
        if err:
            return err
        blob = doc.blob_url or ''
        if blob.startswith('/media/'):
            default_storage.delete(blob[len('/media/'):])
        doc.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class MilestoneChangeRequestViewSet(viewsets.ModelViewSet):
    """Employee / Team Lead submit create-change requests; Admin / Manager /
    Department Head approve or reject. Approval auto-applies the change."""

    queryset = MilestoneChangeRequest.objects.select_related(
        'project', 'requested_by', 'reviewed_by')
    serializer_class = s.MilestoneChangeRequestSerializer
    permission_classes = PERMISSION
    http_method_names = ['get', 'post', 'head', 'options']

    SUBMIT = ('Employee', 'Team Lead', 'Manager', 'Department Head', 'Admin')
    REVIEW = ('Admin', 'Manager', 'Department Head')

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(project__in=scope)
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(project_id=pid) if pid else qs.none()
        st = self.request.query_params.get('status')
        if st:
            qs = qs.filter(status=st)
        return qs

    def create(self, request, *args, **kwargs):
        role = role_name(request.user)
        if role not in self.SUBMIT:
            return Response({'detail': 'Your role cannot submit milestone change requests.'},
                            status=status.HTTP_403_FORBIDDEN)
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        obj = serializer.save(requested_by=request.user)
        # Notify the reviewers: project manager + Department Heads of the
        # requester's department (user ids, not department ids).
        reviewer_ids = [obj.project.manager_id]
        dept_heads = User.objects.filter(role__name='Department Head', is_active=True)
        if request.user.department_id:
            dept_heads = dept_heads.filter(department_id=request.user.department_id)
        reviewer_ids += list(dept_heads.values_list('id', flat=True))
        reviewer_ids = [r for r in reviewer_ids if r and r != request.user.id]
        notify(
            reviewer_ids,
            f'{obj.action_type} request: {obj.target_type}',
            f'{request.user.full_name} requested to {obj.action_type.lower()} '
            f'{obj.target_type.lower()} "{obj.proposed_title}" on {obj.project.project_code}.',
            project=obj.project, link_url='/project', category=Notification.Category.SYSTEM,
        )
        return Response(self.get_serializer(obj).data, status=status.HTTP_201_CREATED)

    def _review(self, request, pk, decision):
        if role_name(request.user) not in self.REVIEW:
            return Response({'detail': 'Only Admin, Manager and Department Head can review requests.'},
                            status=status.HTTP_403_FORBIDDEN)
        obj = self.get_object()
        if obj.status != MilestoneChangeRequest.Status.PENDING:
            return Response({'detail': f'Request already {obj.status.lower()}.'},
                            status=status.HTTP_400_BAD_REQUEST)
        from django.utils import timezone

        obj.status = decision
        obj.reviewed_by = request.user if request.user.is_authenticated else None
        obj.review_note = str(request.data.get('review_note') or '').strip()[:1000] or None
        obj.reviewed_at = timezone.now()
        obj.save(update_fields=['status', 'reviewed_by', 'review_note', 'reviewed_at'])

        applied = None
        if decision == MilestoneChangeRequest.Status.APPROVED:
            applied = self._apply(obj)

        notify(
            [obj.requested_by_id],
            f'Milestone request {decision.lower()}',
            f'Your {obj.target_type.lower()} "{obj.proposed_title}" was {decision.lower()}'
            + (f' — {applied}' if applied else '.'),
            project=obj.project, link_url='/project', category=Notification.Category.SYSTEM,
        )
        return Response(self.get_serializer(obj).data)

    @staticmethod
    def _apply(obj):
        """Auto-apply an approved request; returns a short result phrase."""
        if obj.target_type == MilestoneChangeRequest.TargetType.MILESTONE:
            if obj.action_type == MilestoneChangeRequest.ActionType.CREATE:
                from datetime import timedelta
                from django.utils import timezone as _tz

                due = obj.proposed_due_date or obj.project.target_end_date or (
                    _tz.localdate() + timedelta(days=30))
                m = Milestone.objects.create(
                    project=obj.project,
                    title=obj.proposed_title,
                    description=obj.proposed_description or '',
                    due_date=due,
                )
                return f'created (due {m.due_date})'
            m = Milestone.objects.filter(pk=obj.target_id, project=obj.project).first()
            if m is None:
                return 'target milestone no longer exists'
            m.title = obj.proposed_title
            if obj.proposed_description is not None:
                m.description = obj.proposed_description
            if obj.proposed_due_date is not None:
                m.due_date = obj.proposed_due_date
            m.save()
            return 'applied'
        # Deliverable → projects_projectdocument row
        if obj.action_type == MilestoneChangeRequest.ActionType.CREATE:
            ProjectDocument.objects.create(
                project=obj.project,
                title=obj.proposed_title,
                doc_type='Deliverable',
                blob_url='',
                uploaded_by=obj.reviewed_by,
            )
            return 'created'
        doc = ProjectDocument.objects.filter(pk=obj.target_id, project=obj.project).first()
        if doc is None:
            return 'target deliverable no longer exists'
        doc.title = obj.proposed_title
        doc.save(update_fields=['title'])
        return 'applied'

    def _review_action(self, request, pk, decision):
        return self._review(request, pk, decision)

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        return self._review(request, pk, MilestoneChangeRequest.Status.APPROVED)

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        return self._review(request, pk, MilestoneChangeRequest.Status.REJECTED)


# ── Finance: cost history ledger + budget add / approve ──────────────────
class CostHistoryViewSet(viewsets.ReadOnlyModelViewSet):
    """GET /api/cost-history/ — chronological cost & approval ledger."""

    queryset = CostHistory.objects.select_related(
        'project', 'budget', 'department', 'actor')
    serializer_class = s.CostHistorySerializer
    permission_classes = PERMISSION
    http_method_names = ['get', 'head', 'options']

    def get_queryset(self):
        qs = super().get_queryset()
        scope = scoped_projects_for(self.request.user)
        if scope is not None:
            qs = qs.filter(project__in=scope)
        project = self.request.query_params.get('project')
        if project:
            pid = project_pk_param(project)
            qs = qs.filter(project_id=pid) if pid else qs.none()
        return qs[:200]


class ProjectBudgetView(APIView):
    """POST /api/projects/<id>/budget/ — add a baseline budget AFTER project
    creation. Admin / Manager / Department Head only (403 for Employee and
    Client). Writes a finance_costhistory 'Budget Created' row."""

    permission_classes = PERMISSION

    def post(self, request, pk):
        role = role_name(request.user)
        if role not in DIRECT_EDIT:
            return Response({'detail': 'Your role cannot add a project budget.'},
                            status=status.HTTP_403_FORBIDDEN)
        project = Project.objects.filter(pk=pk).first()
        if project is None:
            return Response({'detail': 'Project not found.'}, status=status.HTTP_404_NOT_FOUND)
        scope = scoped_projects_for(request.user)
        if scope is not None and not scope.filter(pk=project.pk).exists():
            return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        if project.budgets.exists():
            return Response({'detail': 'This project already has a budget.'},
                            status=status.HTTP_400_BAD_REQUEST)
        serializer = s.BudgetInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        data.setdefault('currency', 'INR')
        from django.utils import timezone

        budget = Budget.objects.create(project=project, status=Budget.Status.DRAFT, **data)
        CostHistory.objects.create(
            project=project, budget=budget,
            event_type=CostHistory.EventType.BUDGET_CREATED,
            reference_id=str(budget.id), amount=budget.total_amount,
            currency=budget.currency,
            actor=request.user if request.user.is_authenticated else None,
            notes='Baseline budget created', recorded_at=timezone.now(),
        )
        notify([project.manager_id], 'Budget added',
               f'{project.project_code} — ₹{budget.total_amount} baseline budget recorded.',
               project=project, link_url='/budget', category=Notification.Category.BUDGET)
        return Response(s.BudgetSerializer(budget).data, status=status.HTTP_201_CREATED)


class BudgetApproveView(APIView):
    """POST /api/budgets/<id>/approve/ — Admin & Manager only; stamps
    approved_by/approved_at and writes 'Budget Approved' to cost history."""

    permission_classes = PERMISSION

    def post(self, request, pk):
        if role_name(request.user) not in ('Admin', 'Manager'):
            return Response({'detail': 'Only Admin and Manager can approve budgets.'},
                            status=status.HTTP_403_FORBIDDEN)
        budget = Budget.objects.filter(pk=pk).select_related('project').first()
        if budget is None:
            return Response({'detail': 'Budget not found.'}, status=status.HTTP_404_NOT_FOUND)
        if budget.status == Budget.Status.APPROVED:
            return Response({'detail': 'Budget is already approved.'}, status=status.HTTP_400_BAD_REQUEST)
        from django.utils import timezone

        now = timezone.now()
        budget.status = Budget.Status.APPROVED
        budget.approved_by = request.user if request.user.is_authenticated else None
        budget.approved_at = now
        budget.save(update_fields=['status', 'approved_by', 'approved_at'])
        CostHistory.objects.create(
            project=budget.project, budget=budget,
            event_type=CostHistory.EventType.BUDGET_APPROVED,
            reference_id=str(budget.id), amount=budget.total_amount,
            currency=budget.currency,
            actor=request.user if request.user.is_authenticated else None,
            notes='Baseline budget approved', recorded_at=now,
        )
        notify([budget.project.manager_id, budget.project.client_id], 'Budget approved',
               f'{budget.project.project_code} — ₹{budget.total_amount} budget approved.',
               project=budget.project, link_url='/budget', category=Notification.Category.BUDGET)
        return Response(s.BudgetSerializer(budget).data)


# ── Team roster + employee id management ─────────────────────────────────
class TeamView(APIView):
    """GET /api/team/ — internal staff only (Clients excluded).

    ?project_id=<id> narrows the roster to members assigned to that project
    (allocations or assigned tasks) — required for the Employee view."""

    permission_classes = PERMISSION

    def get(self, request):
        role = role_name(request.user)
        if role == 'Client':
            return Response({'detail': 'The Team module is not available for clients.'},
                            status=status.HTTP_403_FORBIDDEN)
        qs = User.objects.filter(is_active=True).exclude(role__name='Client').select_related(
            'role', 'department').annotate(
            assigned_count=Count('tasks_assigned', distinct=True),
            completed_count=Count('tasks_assigned',
                                  filter=Q(tasks_assigned__status='Completed'), distinct=True),
        )
        project = request.query_params.get('project_id') or request.query_params.get('project')
        pid = project_pk_param(project) if project else None
        if pid:
            member_ids = set(ResourceAllocation.objects.filter(project_id=pid)
                             .values_list('user_id', flat=True))
            member_ids |= set(Task.objects.filter(project_id=pid, assignee__isnull=False)
                              .values_list('assignee_id', flat=True))
            if role == 'Employee':
                member_ids.add(request.user.id)
            qs = qs.filter(id__in=member_ids)
        elif role == 'Employee':
            # No ?project_id= → still only the teammates of the projects this
            # employee actually works on (never the whole company roster).
            scope = scoped_projects_for(request.user)
            if scope is not None:
                member_ids = set(ResourceAllocation.objects.filter(project__in=scope)
                                 .values_list('user_id', flat=True))
                member_ids |= set(Task.objects.filter(project__in=scope, assignee__isnull=False)
                                  .values_list('assignee_id', flat=True))
                member_ids.add(request.user.id)
                qs = qs.filter(id__in=member_ids)
        return Response(s.UserSerializer(qs, many=True).data)


class UserEmployeeIdView(APIView):
    """PATCH /api/users/<id>/employee-id/ — unique employee code management
    for Admin / Manager / Department Head (audit-logged)."""

    permission_classes = PERMISSION

    def patch(self, request, pk):
        if role_name(request.user) not in DIRECT_EDIT:
            return Response({'detail': 'Your role cannot change employee IDs.'},
                            status=status.HTTP_403_FORBIDDEN)
        target = User.objects.filter(pk=pk).select_related('role').first()
        if target is None:
            return Response({'detail': 'User not found.'}, status=status.HTTP_404_NOT_FOUND)
        code = str(request.data.get('employee_code') or '').strip()
        if not code:
            return Response({'employee_code': ['Employee ID is required.']},
                            status=status.HTTP_400_BAD_REQUEST)
        if len(code) > 30:
            return Response({'employee_code': ['Employee ID is limited to 30 characters.']},
                            status=status.HTTP_400_BAD_REQUEST)
        if User.objects.filter(employee_code=code).exclude(pk=target.pk).exists():
            return Response({'employee_code': ['This employee ID is already in use.']},
                            status=status.HTTP_400_BAD_REQUEST)
        old = target.employee_code
        target.employee_code = code
        target.save(update_fields=['employee_code'])
        _audit(request.user, 'employee_id_changed', 'accounts_user', str(target.pk),
               {'from': old, 'to': code}, request)
        return Response(s.UserSerializer(target).data)


# ── Admin user access (Admin-only) ───────────────────────────────────────
class IsAdmin(BasePermission):
    message = 'Admin access required.'

    def has_permission(self, request, view):
        return role_name(request.user) == 'Admin'


def _client_ip(request):
    if request is None:
        return None
    return request.META.get('REMOTE_ADDR')


def _audit(actor, action, target_model, target_id, metadata=None, request=None):
    """Write an accounts_auditlog row (best-effort; never blocks the action)."""
    try:
        AuditLog.objects.create(
            actor=actor if getattr(actor, 'is_authenticated', False) else None,
            action=action,
            target_model=target_model,
            target_id=str(target_id),
            metadata=metadata or {},
            ip_address=_client_ip(request),
        )
    except Exception:
        pass


class AdminUserViewSet(viewsets.ModelViewSet):
    """GET/POST /api/admin/users/ + PATCH/DELETE /api/admin/users/<id>/.

    Admin-only (IsAdmin); every mutation is recorded in accounts_auditlog."""

    queryset = User.objects.select_related('role', 'department').all()
    serializer_class = s.AdminUserSerializer
    permission_classes = [IsAdmin]
    http_method_names = ['get', 'post', 'patch', 'delete', 'head', 'options']

    def get_queryset(self):
        qs = super().get_queryset()
        role = self.request.query_params.get('role')
        if role:
            qs = qs.filter(role__name=role)
        q = self.request.query_params.get('q')
        if q:
            qs = qs.filter(Q(full_name__icontains=q) | Q(email__icontains=q)
                           | Q(employee_code__icontains=q))
        active = self.request.query_params.get('active')
        if active in ('true', '1'):
            qs = qs.filter(is_active=True)
        elif active in ('false', '0'):
            qs = qs.filter(is_active=False)
        return qs

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        _audit(request.user, 'user_created', 'accounts_user', str(user.id),
               {'email': user.email, 'role': user.role.name,
                'employee_code': user.employee_code}, request)
        return Response(self.get_serializer(user).data, status=status.HTTP_201_CREATED)

    def partial_update(self, request, *args, **kwargs):
        user = self.get_object()
        before = {'role': user.role.name, 'department': str(user.department_id),
                  'is_active': user.is_active, 'employee_code': user.employee_code}
        serializer = self.get_serializer(user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        updated = serializer.save()
        after = {'role': updated.role.name, 'department': str(updated.department_id),
                 'is_active': updated.is_active, 'employee_code': updated.employee_code}
        changes = {k: {'from': before[k], 'to': after[k]} for k in before if before[k] != after[k]}
        _audit(request.user, 'user_updated', 'accounts_user', str(updated.id), changes, request)
        return Response(self.get_serializer(updated).data)

    def destroy(self, request, *args, **kwargs):
        user = self.get_object()
        if user.pk == request.user.id:
            return Response({'detail': 'You cannot delete your own account.'},
                            status=status.HTTP_400_BAD_REQUEST)
        _audit(request.user, 'user_deleted', 'accounts_user', str(user.id),
               {'email': user.email, 'employee_code': user.employee_code}, request)
        user.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class AdminRoleViewSet(viewsets.ReadOnlyModelViewSet):
    """GET /api/admin/roles/ + PATCH /api/admin/roles/<id>/ — module-level
    permission flags (Admin-only, audit-logged)."""

    queryset = Role.objects.all()
    serializer_class = s.AdminRoleSerializer
    permission_classes = [IsAdmin]
    http_method_names = ['get', 'patch', 'head', 'options']

    def partial_update(self, request, *args, **kwargs):
        role = self.get_object()
        before = role.permissions
        serializer = self.get_serializer(role, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        updated = serializer.save()
        _audit(request.user, 'role_permissions_updated', 'roles_role', str(updated.id),
               {'from': before, 'to': updated.permissions}, request)
        return Response(self.get_serializer(updated).data)
