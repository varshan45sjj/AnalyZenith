"""Smoke test: build a small object graph and traverse every relation in the join map.

Run: python manage.py shell < scripts/verify_relations.py
"""
import uuid
from datetime import date, timedelta

from django.utils import timezone

from accounts.models import AuditLog, Department, Role, User
from deployments.models import Deployment
from development.models import DailyUpdate
from finance.models import Budget, DepartmentAllocation, Expense, ExtraFundsRequest
from monitoring.models import Incident
from notifications.models import Notification
from projects.models import Project, ProjectDepartment, ProjectDocument
from quality.models import BugReport, TestCase
from reports.models import SavedReport
from resources.models import ResourceAllocation
from tasks.models import Milestone, Task, TaskComment, TaskCompletionReport, TaskDependency

today = date.today()
suffix = uuid.uuid4().hex[:6]

# --- Domain A ---------------------------------------------------------------
admin_role = Role.objects.create(
    name=f'Admin-{suffix}',
    permissions={'projects': {'read': True, 'write': True}, 'finance': {'approve': True}},
    description='Full access',
)
employee_role = Role.objects.create(name=f'Employee-{suffix}', permissions={'projects': {'read': True}})

dept = Department.objects.create(name=f'Engineering-{suffix}', code=f'ENG{suffix[:4]}')
dept2 = Department.objects.create(name=f'Finance-{suffix}', code=f'FIN{suffix[:4]}')

admin = User.objects.create_user(
    email=f'admin-{suffix}@example.com',
    password='pass1234',
    employee_code=f'EMP-A-{suffix}',
    full_name='Admin User',
    role=admin_role,
    is_staff=True,
)
employee = User.objects.create_user(
    email=f'emp-{suffix}@example.com',
    password='pass1234',
    employee_code=f'EMP-E-{suffix}',
    full_name='Employee User',
    role=employee_role,
    department=dept,
)
client = User.objects.create_user(
    email=f'client-{suffix}@example.com',
    password='pass1234',
    employee_code=f'EMP-C-{suffix}',
    full_name='Client User',
    role=employee_role,
)

# accounts_user.id -> departments_department.head_id (1:1 head link)
dept.head = admin
dept.save()

AuditLog.objects.create(
    actor=admin, action='user.create', target_model='accounts.User',
    target_id=str(employee.id), metadata={'ip': '127.0.0.1'}, ip_address='127.0.0.1',
)

# --- Domain B ---------------------------------------------------------------
project = Project.objects.create(
    project_code=f'PRJ-{suffix}',
    name='AZ Platform',
    methodology='Agile',
    status='Active Development',
    client=client,
    manager=admin,
    start_date=today,
    target_end_date=today + timedelta(days=90),
)
ProjectDepartment.objects.create(project=project, department=dept)
ProjectDepartment.objects.create(project=project, department=dept2)
ProjectDocument.objects.create(
    project=project, uploaded_by=admin, title='SRS', doc_type='Requirement',
    blob_url='blob://srs.pdf', is_client_visible=True,
)

# --- Domain C ---------------------------------------------------------------
budget = Budget.objects.create(
    project=project, total_amount=100000, contingency_amount=10000, approved_by=admin,
    approved_at=timezone.now(), status='Approved',
)
DepartmentAllocation.objects.create(budget=budget, department=dept, allocated_amount=60000)
Expense.objects.create(
    budget=budget, department=dept, logged_by=employee,
    category='Infrastructure', amount=1500, incurred_date=today,
)
ExtraFundsRequest.objects.create(
    budget=budget, department=dept, requested_by=employee,
    requested_amount=5000, justification='More VMs',
)
ResourceAllocation.objects.create(
    project=project, user=employee, department=dept,
    project_role='Backend Dev', workload_pct=80,
    allocated_from=today, allocated_to=today + timedelta(days=60),
)

# --- Domain D ---------------------------------------------------------------
milestone = Milestone.objects.create(
    project=project, title='M1', due_date=today + timedelta(days=30),
)
task = Task.objects.create(
    project=project, milestone=milestone, department=dept,
    assignee=employee, created_by=admin, title='Build API', priority='High',
    estimated_hours=40, due_date=today + timedelta(days=10),
)
subtask = Task.objects.create(
    project=project, parent_task=task, assignee=employee, title='Auth endpoint',
)
TaskDependency.objects.create(task=subtask, depends_on_task=task)

DailyUpdate.objects.create(
    project=project, task=task, author=employee,
    summary='Progress made', hours_logged=6.5, log_date=today,
)
testcase = TestCase.objects.create(
    project=project, task=task, created_by=employee,
    title='Login works', steps='1. Open login', expected_result='Logged in',
)
bug = BugReport.objects.create(
    project=project, test_case=testcase, reporter=employee, assignee=admin,
    title='Crash on login', description='500 error', severity='High',
)
deployment = Deployment.objects.create(
    project=project, version='1.2.0', environment='Staging',
    checklist={'smoke': True}, deployed_by=admin, approved_by=admin, deployed_at=timezone.now(),
)
incident = Incident.objects.create(
    project=project, deployment=deployment, reported_by=admin,
    title='API down', severity='SEV2', uptime_impact_mins=15,
)

# --- Domain E ---------------------------------------------------------------
comment = TaskComment.objects.create(
    task=task, author=employee, body='Looks good — pushing the fix now.',
)
completion_report = TaskCompletionReport.objects.create(
    task=task, submitted_by=employee,
    git_commit_id='abc1234', report_summary='Feature complete, all tests green.',
)
Notification.objects.create(
    recipient=employee, project=project, category='Task',
    title='Task assigned', body='Build API assigned to you',
)
SavedReport.objects.create(
    project=project, generated_by=admin, report_type='Executive Summary',
    file_blob_url='blob://exec.pdf',
)

# --- Traverse the join map --------------------------------------------------
checks = []

# roles_role -> accounts_user
checks.append(('role.users', admin_role.users.count() >= 1))
# departments_department -> accounts_user (members) & head 1:1
checks.append(('dept.members', dept.members.count() == 1))
checks.append(('dept.head -> user', dept.head_id == admin.id))
checks.append(('user -> dept', employee.department_id == dept.id))
# user -> projects (client / manager)
checks.append(('project.client', project.client_id == client.id))
checks.append(('project.manager', project.manager_id == admin.id))
# project -> projectdepartment -> department
checks.append(('project M:N departments', project.project_departments.count() == 2))
# project -> budget -> expense / allocation / extra funds
checks.append(('budget -> project', budget.project_id == project.id))
checks.append(('alloc -> budget', budget.department_allocations.count() == 1))
checks.append(('expense -> budget', budget.expenses.count() == 1))
checks.append(('extra funds -> budget', budget.extra_funds_requests.count() == 1))
# project -> resource allocation -> user
checks.append(('resource -> user', project.resource_allocations.first().user_id == employee.id))
# project -> milestone -> task -> subtask -> dependency
checks.append(('milestone -> tasks', milestone.tasks.count() == 1))
checks.append(('task parent/subtask', task.subtasks.count() == 1))
checks.append(('task dependency', subtask.dependencies.first().depends_on_task_id == task.id))
# task -> daily update / test case -> bug report
checks.append(('daily update -> task', task.daily_updates.count() == 1))
checks.append(('bug -> testcase', testcase.bug_reports.count() == 1))
# project -> deployment -> incident
checks.append(('deployment -> incident', deployment.incidents.count() == 1))
checks.append(('incident -> deployment', incident.deployment_id == deployment.id))
# task -> comments / completion report
checks.append(('task -> comments', task.comments.count() == 1))
checks.append(('task -> completion report', task.completion_reports.count() == 1))
checks.append(('comment -> author', comment.author_id == employee.id))
checks.append(('report -> submitter', completion_report.submitted_by_id == employee.id))
# notifications / reports
checks.append(('notification -> recipient', employee.notifications.count() == 1))
checks.append(('report -> project', project.saved_reports.count() == 1))
# audit log actor
checks.append(('audit -> actor', admin.audit_logs.count() == 1))

# Reverse accessors from User across domains
checks.append(('user.tasks_assigned', employee.tasks_assigned.count() >= 1))
checks.append(('user.bugs_assigned', admin.bug_reports_assigned.count() >= 1))
checks.append(('user.deployments_made', admin.deployments_made.count() >= 1))
checks.append(('user.task_comments', employee.task_comments.count() == 1))
checks.append(('user.daily_updates', employee.daily_updates.count() == 1))

failed = [name for name, ok in checks if not ok]
for name, ok in checks:
    print(f'{"PASS" if ok else "FAIL"}  {name}')
print(f'\n{len(checks) - len(failed)}/{len(checks)} relation checks passed')

# Clean up smoke-test data so the DB stays pristine (child rows cascade).
project.delete()
budget.delete()
Notification.objects.filter(title='Task assigned').delete()
SavedReport.objects.filter(report_type='Executive Summary').delete()
Incident.objects.filter(title='API down').delete()
DailyUpdate.objects.filter(summary='Progress made').delete()
AuditLog.objects.filter(action='user.create').delete()
User.objects.filter(email__endswith=f'@example.com').delete()
Role.objects.filter(name__in=[f'Admin-{suffix}', f'Employee-{suffix}']).delete()
Department.objects.filter(code__in=[f'ENG{suffix[:4]}', f'FIN{suffix[:4]}']).delete()
print('Cleanup complete')

assert not failed, f'Failed: {failed}'
