"""Reset AnalyZenith to a clean slate and seed the 12 reference login accounts.

Run: python scripts/reset_and_seed.py

What it does (in order):
  1. Wipes every project/task record and the related demo rows so the platform
     starts with 0 projects and 0 tasks - new AZ-Proj-001-… / AZ-TSK-001-001-…
     records are then created completely fresh by Admin or Manager users.
  2. Replaces every account in accounts_user with the 12 reference users below,
     mapped onto the existing roles_role and departments_department rows with
     properly hashed (Django set_password) passwords.

Idempotent: safe to re-run - it always wipes first.
"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from accounts.models import AuditLog, Attendance, ClientProfile, Department, Role, User, next_employee_code  # noqa: E402
from deployments.models import Deployment  # noqa: E402
from development.models import DailyUpdate  # noqa: E402
from finance.models import Budget, CostHistory, Expense  # noqa: E402
from monitoring.models import Incident  # noqa: E402
from notifications.models import Notification  # noqa: E402
from projects.models import Project, ProjectDepartment, ProjectDocument  # noqa: E402
from quality.models import BugReport, TestCase  # noqa: E402
from reports.models import SavedReport  # noqa: E402
from resources.models import ResourceAllocation  # noqa: E402
from tasks.models import (  # noqa: E402
    Milestone, MilestoneChangeRequest, Task, TaskActivity, TaskAttachment, TaskComment,
    TaskCompletionReport, TaskDependency,
)

# -- 1. wipe - children first, projects before the users they PROTECT ------
WIPE = [
    # audit rows are NOT cascaded (actor SET NULL, target_id is a string) and
    # attendance/client profiles die with their user - wipe them explicitly so
    # a reset really is a clean slate.
    ('accounts_auditlog', AuditLog),
    ('accounts_attendance', Attendance),
    ('accounts_clientprofile', ClientProfile),
    ('finance_costhistory', CostHistory),       # FKs to project + budget
    ('tasks_milestonechangerequest', MilestoneChangeRequest),
    ('tasks_taskactivity', TaskActivity),       # FK to task
    ('notifications_notification', Notification),
    ('tasks_taskcomment', TaskComment),
    ('tasks_taskcompletionreport', TaskCompletionReport),
    ('tasks_taskdependency', TaskDependency),
    ('tasks_taskattachment', TaskAttachment),
    ('tasks_task', Task),
    ('tasks_milestone', Milestone),
    ('projects_projectdocument', ProjectDocument),
    ('projects_projectdepartment', ProjectDepartment),
    ('projects_project', Project),
    ('resources_resourceallocation', ResourceAllocation),
    ('finance_expense', Expense),
    ('finance_budget', Budget),          # cascades department allocations + extra funds
    # demo rows outside the core list that reference users/projects and would
    # otherwise block the accounts_user replacement below
    ('development_dailyupdate', DailyUpdate),
    ('quality_testcase', TestCase),
    ('quality_bugreport', BugReport),
    ('deployments_deployment', Deployment),
    ('monitoring_incident', Incident),
    ('reports_savedreport', SavedReport),
]

print('-- 1. wiping demo data ----------------------------------------------')
for label, model in WIPE:
    n = model.objects.count()
    if n:
        model.objects.all().delete()
    print(f'  {label:<34} {n} row(s)')

old_users = User.objects.count()
User.objects.all().delete()
print(f'  {"accounts_user":<34} {old_users} row(s)')

# uploaded bytes (task attachments, project documents) go with their rows
from django.conf import settings as _settings  # noqa: E402
import shutil  # noqa: E402

for sub in ('tasks', 'documents'):
    path = os.path.join(str(_settings.MEDIA_ROOT), sub)
    if os.path.isdir(path):
        shutil.rmtree(path, ignore_errors=True)
        print(f'  media/{sub:<30} cleared')

# -- 2. roles - module access matrix (mirrors AnalyZenith V2 spec §RBAC) ---
ACCESS_MATRIX = {
    'Admin': {
        'dashboard': 'System-wide', 'project': 'All', 'task': 'Oversight',
        'team': 'All', 'budget': 'Oversight', 'reports': 'System-wide',
        'notifications': 'System', 'admin_modules': 'Full',
    },
    'Manager': {
        'dashboard': 'Overall', 'project': 'Edit', 'task': 'Manage',
        'team': 'Manage', 'budget': 'Manage', 'reports': 'Project Reports',
        'notifications': 'Project', 'admin_modules': 'View Depts only',
    },
    'Department Head': {
        'dashboard': 'Department', 'project': 'View / Manage Dept', 'task': 'Assign / Review',
        'team': 'Manage Dept Team', 'budget': 'Dept View / Request', 'reports': 'Dept Reports',
        'notifications': 'Department', 'admin_modules': 'Limited Dept View',
    },
    'Employee': {
        'dashboard': 'Personal', 'project': 'View', 'task': 'Update',
        'team': 'View', 'budget': 'No', 'reports': 'Personal Reports',
        'notifications': 'Personal', 'admin_modules': 'View Depts only',
    },
    'Client': {
        'dashboard': 'Project', 'project': 'View', 'task': 'View',
        'team': 'No', 'budget': 'Summary', 'reports': 'Client Reports',
        'notifications': 'Personal', 'admin_modules': 'No',
    },
}

print('-- 2. roles ---------------------------------------------------------')
for role_name, matrix in ACCESS_MATRIX.items():
    role, _ = Role.objects.get_or_create(
        name=role_name,
        defaults={'description': f'{role_name} access level'},
    )
    role.permissions = {'modules': matrix}
    role.save(update_fields=['permissions'])
    print(f'  role  {role_name}')

# -- 3. departments -------------------------------------------------------
DEPARTMENTS = [
    ('Engineering', 'ENG', 'Software delivery'),
    ('Quality Assurance', 'QA', 'Testing & QA'),
    ('Finance', 'FIN', 'Budgets & billing'),
    ('Design', 'DSN', 'UX & UI design'),
]

print('-- 3. departments ---------------------------------------------------')
depts = {}
for name, code, desc in DEPARTMENTS:
    dept, _ = Department.objects.get_or_create(
        code=code, defaults={'name': name, 'description': desc},
    )
    depts[code] = dept
    print(f'  dept  {name} ({code})')

# -- 4. the 12 reference accounts -----------------------------------------
# Employee IDs come from the shared flat sequence (EMP-0001, EMP-0002, …)
# assigned in row order — no LGN-ADM / LGN-MGR / LGN-CLI sub-categories.
# role,             email,                             password,       full_name,            designation,                   dept
ACCOUNTS = [
    ('Admin',           'rajeshwari.iyer@analyzenith.com',  'Admin@1234',   'Rajeshwari Iyer',    'Platform Administrator',      None),
    ('Manager',         'arjun.mehta@analyzenith.com',      'Manager@1234', 'Arjun Mehta',        'Project Manager',             'ENG'),
    ('Manager',         'kavya.nair@analyzenith.com',       'Manager@1234', 'Kavya Nair',         'Project Manager',             'ENG'),
    ('Department Head', 'vikram.s@analyzenith.com',         'DeptHead@1234','Vikram Subramanian', 'Engineering Department Head', 'ENG'),
    ('Department Head', 'meera.deshmukh@analyzenith.com',   'DeptHead@1234','Meera Deshmukh',     'QA Department Head',          'QA'),
    ('Employee',        'karthik.rajan@analyzenith.com',    'Emp@1234',     'Karthik Rajan',      'Software Engineer',           'ENG'),
    ('Employee',        'priya.kapoor@analyzenith.com',     'Emp@1234',     'Priya Kapoor',       'Software Engineer',           'ENG'),
    ('Employee',        'rohan.kulkarni@analyzenith.com',   'Emp@1234',     'Rohan Kulkarni',     'Software Engineer',           'ENG'),
    ('Employee',        'ananya.sharma@analyzenith.com',    'Emp@1234',     'Ananya Sharma',      'QA Engineer',                 'QA'),
    ('Employee',        'siddharth.menon@analyzenith.com',  'Emp@1234',     'Siddharth Menon',    'UI/UX Designer',              'DSN'),
    ('Client',          'david.chen@acmecorp.com',          'Client@1234',  'David Chen',         'Client Stakeholder',          None),
    ('Client',          'sarah.jenkins@globex.com',         'Client@1234',  'Sarah Jenkins',      'Client Stakeholder',          None),
]

print('-- 4. accounts ------------------------------------------------------')
for role_name, email, password, full_name, designation, dept_code in ACCOUNTS:
    role = Role.objects.get(name=role_name)
    dept = depts.get(dept_code) if dept_code else None
    code = next_employee_code()          # EMP-0001, EMP-0002, … (flat pool)
    User.objects.create_user(
        email=email,
        password=password,          # hashed by UserManager.set_password
        employee_code=code,
        full_name=full_name,
        designation=designation,
        role=role,
        department=dept,
        is_staff=(role_name == 'Admin'),
        is_superuser=(role_name == 'Admin'),
    )
    print(f'  {role_name:<16} {code:<10} {full_name:<22} {email:<36} dept={dept_code or "-"}')

# department heads (Department.head is SET NULL when users are deleted)
depts['ENG'].head = User.objects.get(email='vikram.s@analyzenith.com')
depts['ENG'].save(update_fields=['head'])
depts['QA'].head = User.objects.get(email='meera.deshmukh@analyzenith.com')
depts['QA'].save(update_fields=['head'])

# -- summary --------------------------------------------------------------
print('-- summary ----------------------------------------------------------')
print(f'  projects={Project.objects.count()}  tasks={Task.objects.count()}  '
      f'users={User.objects.count()}  roles={Role.objects.count()}  '
      f'departments={Department.objects.count()}')
print('  RESET DONE - logins:')
for _, email, password, full_name, _, _ in ACCOUNTS:
    print(f'    {email:<36} {password:<13} ({full_name})')
