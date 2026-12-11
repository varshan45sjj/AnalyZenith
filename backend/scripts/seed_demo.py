"""Seed realistic demo data so the API and frontend have something to show.

Run: python scripts/seed_demo.py
Idempotent: exits if already seeded.
"""
import os
import sys
from datetime import date, timedelta

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from accounts.models import AuditLog, Department, Role, User  # noqa: E402
from deployments.models import Deployment  # noqa: E402
from development.models import DailyUpdate  # noqa: E402
from finance.models import Budget, DepartmentAllocation, Expense, ExtraFundsRequest  # noqa: E402
from monitoring.models import Incident  # noqa: E402
from notifications.models import Notification  # noqa: E402
from projects.models import Project, ProjectDepartment, ProjectDocument  # noqa: E402
from quality.models import BugReport, TestCase  # noqa: E402
from reports.models import SavedReport  # noqa: E402
from resources.models import ResourceAllocation  # noqa: E402
from tasks.models import Milestone, Task, TaskDependency  # noqa: E402

if User.objects.filter(email__iendswith='@analyzenith.com').exists():
    print('Demo data was replaced by scripts/reset_and_seed.py (clean slate +')
    print('12 reference accounts) — refusing to repopulate the old sample rows.')
    sys.exit(0)

if User.objects.filter(email='admin@azcorp.io').exists():
    print('Already seeded — nothing to do.')
    sys.exit(0)

today = date.today()

# ── Domain A: roles, departments, users ──────────────────────────────────
roles = {}
for name, perms, desc in [
    ('Admin', {'*': True}, 'Full system access'),
    ('Manager', {'projects': {'read': True, 'write': True}, 'finance': {'read': True},
                 'tasks': {'read': True, 'write': True}, 'reports': {'read': True}},
     'Runs projects end to end'),
    ('Department Head', {'projects': {'read': True}, 'tasks': {'read': True, 'write': True},
                         'resources': {'read': True, 'write': True}, 'reports': {'read': True}},
     'Leads a department'),
    ('Employee', {'projects': {'read': True}, 'tasks': {'read': True, 'write': True}}, 'Individual contributor'),
    ('Client', {'projects': {'read': True}, 'reports': {'read': True}}, 'External stakeholder'),
]:
    roles[name] = Role.objects.create(name=name, permissions=perms, description=desc)

depts = {}
for name, code, desc in [
    ('Engineering', 'ENG', 'Software delivery'),
    ('Quality Assurance', 'QA', 'Testing & QA'),
    ('Finance', 'FIN', 'Budgets & billing'),
    ('Design', 'DSN', 'UX & UI design'),
]:
    depts[code] = Department.objects.create(name=name, code=code, description=desc)


def mk_user(email, code, full_name, designation, role, dept=None, staff=False):
    return User.objects.create_user(
        email=email, password='Demo1234!', employee_code=code,
        full_name=full_name, designation=designation,
        role=roles[role], department=dept, is_staff=staff,
    )


admin = mk_user('admin@azcorp.io', 'EMP-001', 'Ava Admin', 'Platform Administrator', 'Admin', depts['ENG'], staff=True)
manager = mk_user('mike.manager@azcorp.io', 'EMP-002', 'Mike Manager', 'Project Manager', 'Manager', depts['ENG'])
head = mk_user('helen.head@azcorp.io', 'EMP-003', 'Helen Head', 'Engineering Head', 'Department Head', depts['ENG'])
qa_head = mk_user('quinn.qa@azcorp.io', 'EMP-004', 'Quinn Quality', 'QA Lead', 'Department Head', depts['QA'])
emp1 = mk_user('emma.dev@azcorp.io', 'EMP-005', 'Emma Developer', 'Backend Engineer', 'Employee', depts['ENG'])
emp2 = mk_user('eli.dev@azcorp.io', 'EMP-006', 'Eli Developer', 'Frontend Engineer', 'Employee', depts['ENG'])
emp3 = mk_user('sara.tester@azcorp.io', 'EMP-007', 'Sara Tester', 'QA Engineer', 'Employee', depts['QA'])
fin = mk_user('fred.finance@azcorp.io', 'EMP-008', 'Fred Finance', 'Financial Analyst', 'Employee', depts['FIN'])
client = mk_user('chris.client@northwind.com', 'CLI-001', 'Chris Client', 'Northwind Digital', 'Client')

depts['ENG'].head = head
depts['ENG'].save()
depts['QA'].head = qa_head
depts['QA'].save()

# ── Domain B: projects ───────────────────────────────────────────────────
p1 = Project.objects.create(
    name='Azure Data Platform',
    description='Migration of on-prem data warehouse to Azure.',
    objectives='50% faster reporting; 99.9% uptime.',
    methodology='Scrum', status='Active Development',
    client=client, manager=manager,
    start_date=today - timedelta(days=60), target_end_date=today + timedelta(days=60),
)
p2 = Project.objects.create(
    name='Supply Chain Analytics',
    description='Predictive analytics for logistics.',
    objectives='Reduce stockouts by 20%.',
    methodology='Kanban', status='Testing & QA',
    client=client, manager=manager,
    start_date=today - timedelta(days=120), target_end_date=today + timedelta(days=15),
)
p3 = Project.objects.create(
    name='Customer Portal Revamp',
    description='New self-service portal for end customers.',
    objectives='NPS +15 points.',
    methodology='Agile', status='Initiation',
    client=client, manager=admin,
    start_date=today + timedelta(days=10), target_end_date=today + timedelta(days=120),
)

for proj, dcodes in [(p1, ['ENG', 'QA', 'DSN']), (p2, ['ENG', 'QA']), (p3, ['DSN', 'ENG'])]:
    for c in dcodes:
        ProjectDepartment.objects.create(project=proj, department=depts[c])

ProjectDocument.objects.create(
    project=p1, uploaded_by=manager, title=f'{p1.project_code} Requirements', doc_type='Requirement',
    blob_url='blob://az101-srs.pdf', is_client_visible=True)
ProjectDocument.objects.create(
    project=p1, uploaded_by=head, title=f'{p1.project_code} Architecture', doc_type='Architecture',
    blob_url='blob://az101-arch.pdf')
ProjectDocument.objects.create(
    project=p2, uploaded_by=manager, title=f'{p2.project_code} Contract', doc_type='Contract',
    blob_url='blob://az102-contract.pdf', is_client_visible=True)

# ── Domain C: finance & resources ────────────────────────────────────────
b1 = Budget.objects.create(
    project=p1, total_amount=250000, contingency_amount=25000, spent_amount=96500,
    currency='USD', status='Approved', approved_by=admin, approved_at=today - timedelta(days=55))
b2 = Budget.objects.create(
    project=p2, total_amount=120000, contingency_amount=10000, spent_amount=118750,
    currency='USD', status='Exceeded', approved_by=admin, approved_at=today - timedelta(days=115))
b3 = Budget.objects.create(project=p3, total_amount=80000, status='Draft')

DepartmentAllocation.objects.create(budget=b1, department=depts['ENG'], allocated_amount=150000, spent_amount=70000)
DepartmentAllocation.objects.create(budget=b1, department=depts['QA'], allocated_amount=50000, spent_amount=16500)
DepartmentAllocation.objects.create(budget=b1, department=depts['DSN'], allocated_amount=50000, spent_amount=10000)
DepartmentAllocation.objects.create(budget=b2, department=depts['ENG'], allocated_amount=80000, spent_amount=79000)
DepartmentAllocation.objects.create(budget=b2, department=depts['QA'], allocated_amount=40000, spent_amount=39750)

Expense.objects.create(budget=b1, department=depts['ENG'], logged_by=fin, category='Infrastructure',
                       amount=32000, description='Azure VMs & storage', incurred_date=today - timedelta(days=40))
Expense.objects.create(budget=b1, department=depts['ENG'], logged_by=fin, category='Software License',
                       amount=18500, description='JetBrains + GitHub seats', incurred_date=today - timedelta(days=30))
Expense.objects.create(budget=b1, department=depts['QA'], logged_by=fin, category='Payroll',
                       amount=46000, description='Q4 QA payroll', incurred_date=today - timedelta(days=10))
Expense.objects.create(budget=b2, department=depts['ENG'], logged_by=fin, category='Infrastructure',
                       amount=61000, description='Cloud burst during load tests', incurred_date=today - timedelta(days=20))

ExtraFundsRequest.objects.create(
    budget=b2, department=depts['QA'], requested_by=qa_head, reviewed_by=None,
    requested_amount=15000, justification='Additional load-testing environment', status='Pending')

ResourceAllocation.objects.create(project=p1, user=emp1, department=depts['ENG'],
                                  project_role='Backend Dev', workload_pct=80,
                                  allocated_from=today - timedelta(days=60), allocated_to=today + timedelta(days=60))
ResourceAllocation.objects.create(project=p1, user=emp2, department=depts['ENG'],
                                  project_role='Frontend Dev', workload_pct=60,
                                  allocated_from=today - timedelta(days=45), allocated_to=today + timedelta(days=60))
ResourceAllocation.objects.create(project=p1, user=emp3, department=depts['QA'],
                                  project_role='QA Engineer', workload_pct=50,
                                  allocated_from=today - timedelta(days=30), allocated_to=today + timedelta(days=60))
ResourceAllocation.objects.create(project=p2, user=emp1, department=depts['ENG'],
                                  project_role='Tech Lead', workload_pct=100,
                                  allocated_from=today - timedelta(days=120), allocated_to=today + timedelta(days=15))

# ── Domain D: milestones, tasks, QA, deployments, monitoring ─────────────
m1 = Milestone.objects.create(project=p1, title='Phase 1 — Ingestion',
                              due_date=today - timedelta(days=10), is_completed=True,
                              completed_at=today - timedelta(days=12))
m2 = Milestone.objects.create(project=p1, title='Phase 2 — Warehousing',
                              due_date=today + timedelta(days=20))
m3 = Milestone.objects.create(project=p2, title='UAT Sign-off',
                              due_date=today + timedelta(days=10), client_approved=True)

t1 = Task.objects.create(project=p1, milestone=m1, department=depts['ENG'], assignee=emp1,
                         created_by=manager, title='Set up ingestion pipeline', priority='High',
                         status='Completed', estimated_hours=40, actual_hours=44,
                         due_date=today - timedelta(days=15))
t2 = Task.objects.create(project=p1, milestone=m2, department=depts['ENG'], assignee=emp1,
                         created_by=manager, title='Dimensional model design', priority='Critical',
                         status='In Progress', estimated_hours=32, actual_hours=18,
                         due_date=today + timedelta(days=7))
t3 = Task.objects.create(project=p1, milestone=m2, department=depts['ENG'], assignee=emp2,
                         created_by=head, title='Dashboard components', priority='Medium',
                         status='In Review', estimated_hours=24, actual_hours=20,
                         due_date=today + timedelta(days=5))
t4 = Task.objects.create(project=p1, milestone=m2, department=depts['QA'], assignee=emp3,
                         created_by=qa_head, title='Regression suite for ETL', priority='High',
                         status='Blocked', blocker_reason='Waiting on prod-like data',
                         estimated_hours=16, actual_hours=4, due_date=today + timedelta(days=3))
t5 = Task.objects.create(project=p1, milestone=m2, department=depts['DSN'], assignee=emp2,
                         created_by=manager, title='Dashboard wireframes', priority='Low',
                         status='To Do', estimated_hours=12, due_date=today + timedelta(days=12))
sub = Task.objects.create(project=p1, milestone=m2, department=depts['ENG'], parent_task=t2,
                          assignee=emp1, created_by=manager, title='Star schema ERD', priority='High',
                          status='In Progress', estimated_hours=8, actual_hours=5,
                          due_date=today + timedelta(days=2))
t6 = Task.objects.create(project=p2, milestone=m3, department=depts['QA'], assignee=emp3,
                         created_by=qa_head, title='UAT script execution', priority='Critical',
                         status='In Progress', estimated_hours=20, actual_hours=14,
                         due_date=today + timedelta(days=6))
TaskDependency.objects.create(task=t4, depends_on_task=t2)

DailyUpdate.objects.create(project=p1, task=t2, author=emp1, summary='ERD 80% done, reviewing with Helen',
                           hours_logged=6.5, log_date=today)
DailyUpdate.objects.create(project=p1, task=t3, author=emp2, summary='Charts wired to mock API',
                           hours_logged=7, log_date=today)
DailyUpdate.objects.create(project=p2, task=t6, author=emp3, summary='28/40 UAT cases passed',
                           hours_logged=8, log_date=today, blockers='Flaky SSO login case')

tc1 = TestCase.objects.create(project=p1, task=t1, created_by=emp3,
                              title='CSV ingestion happy path', steps='1. Upload sample CSV\n2. Run pipeline',
                              expected_result='Rows land in raw layer', execution_status='Passed')
tc2 = TestCase.objects.create(project=p1, task=t4, created_by=emp3,
                              title='Late-arriving facts', steps='1. Insert backdated rows\n2. Re-run merge',
                              expected_result='SCD2 history correct', execution_status='Failed')
tc3 = TestCase.objects.create(project=p2, task=t6, created_by=emp3,
                              title='Forecast accuracy check', steps='1. Run model on holdout set',
                              expected_result='MAPE < 15%', execution_status='Pending')

BugReport.objects.create(project=p1, test_case=tc2, reporter=emp3, assignee=emp1,
                         title='Duplicate keys on re-run', description='Merge job duplicates rows after retry.',
                         severity='High', status='Assigned')
BugReport.objects.create(project=p1, test_case=tc1, reporter=emp3, assignee=emp2,
                         title='Chart tooltip clipped', description='Tooltip cut off at panel edge.',
                         severity='Low', status='Fixed')
BugReport.objects.create(project=p2, test_case=tc3, reporter=emp3, assignee=emp1,
                         title='Forecast drift after retrain', description='MAPE jumped to 21%.',
                         severity='Blocker', status='Open')

Deployment.objects.create(project=p1, version='1.4.0', environment='Production',
                          checklist={'smoke': True, 'rollback_plan': True},
                          status='Deployed', deployed_by=admin, approved_by=manager,
                          deployed_at=today - timedelta(days=5))
Deployment.objects.create(project=p1, version='1.5.0-rc1', environment='Staging',
                          checklist={'smoke': True, 'rollback_plan': False},
                          status='Pending Approval', deployed_by=admin)
Deployment.objects.create(project=p2, version='2.1.0', environment='Production',
                          checklist={'smoke': False}, status='Failed',
                          deployed_by=admin, deployed_at=today - timedelta(days=2))

Incident.objects.create(project=p1, deployment=None, reported_by=admin,
                        title='Elevated API latency', severity='SEV2', uptime_impact_mins=18,
                        root_cause='Connection pool exhaustion', status='Resolved')
Incident.objects.create(project=p2, deployment=None, reported_by=qa_head,
                        title='Nightly job missed SLA', severity='SEV4', uptime_impact_mins=0,
                        status='Mitigated')

# ── Domain E: notifications, reports ─────────────────────────────────────
Notification.objects.create(recipient=manager, project=p1, category='Budget',
                            title='AZ-102 budget exceeded', body='Spent 118,750 of 120,000.', link_url='/finance')
Notification.objects.create(recipient=emp1, project=p1, category='Task',
                            title='Task assigned', body='Dimensional model design assigned to you.', link_url='/tasks')
Notification.objects.create(recipient=qa_head, project=p2, category='QA',
                            title='Blocker bug filed', body='Forecast drift after retrain.', link_url='/quality')
Notification.objects.create(recipient=admin, project=p1, category='Deployment',
                            title='1.5.0-rc1 awaiting approval', body='Staging deployment needs sign-off.',
                            link_url='/operations')

SavedReport.objects.create(project=p1, generated_by=manager, report_type='Executive Summary',
                           file_blob_url='blob://az101-exec.pdf', is_client_visible=True)
SavedReport.objects.create(project=p2, generated_by=fin, report_type='Budget Variance',
                           file_blob_url='blob://az102-variance.pdf')
SavedReport.objects.create(project=p2, generated_by=qa_head, report_type='QA Metrics',
                           file_blob_url='blob://az102-qa.pdf', is_client_visible=True)

AuditLog.objects.create(actor=admin, action='project.create', target_model='projects.Project',
                        target_id=str(p1.id), metadata={'source': 'seed'}, ip_address='127.0.0.1')
AuditLog.objects.create(actor=manager, action='budget.approve', target_model='finance.Budget',
                        target_id=str(b1.id), metadata={'amount': 250000}, ip_address='127.0.0.1')

print('Seeded:')
print(f'  roles={Role.objects.count()} departments={Department.objects.count()} users={User.objects.count()}')
print(f'  projects={Project.objects.count()} tasks={Task.objects.count()} budgets={Budget.objects.count()}')
print(f'  bugs={BugReport.objects.count()} incidents={Incident.objects.count()} notifications={Notification.objects.count()}')
