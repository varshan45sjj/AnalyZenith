"""Link the 5 RBAC login accounts into the seeded project data.

Every demo role needs a real multi-project scope for the Project Switcher:

  Admin           -> all projects (role-based, no linking needed)
  Manager         -> manages Customer Portal Revamp + Supply Chain Analytics,
                    allocated 30% to Azure Data Platform (managed ∪ allocated)
  Department Head -> Engineering M:N links already cover all3 projects
  Employee        -> allocated 70% Azure Data Platform + 40% Customer Portal
                    (= 110% combined workload -> over-allocation warning)
  Client          -> client of Customer Portal Revamp + Supply Chain Analytics

Idempotent: safe to re-run (get_or_create on allocations, assigns FKs directly).
Run: python scripts/link_demo_logins.py
"""
import os
import sys
from datetime import timedelta

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from django.utils import timezone  # noqa: E402

from accounts.models import User  # noqa: E402
from projects.models import Project  # noqa: E402
from resources.models import ResourceAllocation  # noqa: E402

users = {u.email: u for u in User.objects.all()}
manager = users['manager@azcorp.io']
employee = users['employee@azcorp.io']
client = users['client@azcorp.io']

projects = {p.name: p for p in Project.objects.all()}
portal = projects['Customer Portal Revamp']
supply = projects['Supply Chain Analytics']
azure = projects['Azure Data Platform']

# ── Manager: manages two projects, allocated to a third ───────────────────
portal.manager = manager
portal.save(update_fields=['manager'])
supply.manager = manager
supply.save(update_fields=['manager'])

# ── Client: owns two projects (client_id 1:N) ─────────────────────────────
portal.client = client
portal.save(update_fields=['client'])
supply.client = client
supply.save(update_fields=['client'])

# ── Employee: two allocations totalling 110% -> workload warning ───────────
today = timezone.localdate()
for project, pct, proj_role in [
    (azure, 70, 'Backend Engineer'),
    (portal, 40, 'QA Support'),
]:
    _, created = ResourceAllocation.objects.get_or_create(
        project=project, user=employee,
        defaults={
            'department': employee.department,
            'project_role': proj_role,
            'workload_pct': pct,
            'allocated_from': today - timedelta(days=30),
            'allocated_to': today + timedelta(days=90),
        },
    )
    if created:
        print(f'  allocated {employee.email} -> {project.project_code} ({pct}%)')

# ── Manager allocation on the third project ───────────────────────────────
_, created = ResourceAllocation.objects.get_or_create(
    project=azure, user=manager,
    defaults={
        'department': manager.department,
        'project_role': 'Delivery Manager',
        'workload_pct': 30,
        'allocated_from': today - timedelta(days=30),
        'allocated_to': today + timedelta(days=90),
    },
)
if created:
    print(f'  allocated {manager.email} -> {azure.project_code} (30%)')

print('Done. Scopes:')
print(f'  manager@  : manages {portal.project_code}, {supply.project_code} + allocated {azure.project_code}')
print(f'  employee@ : allocated {azure.project_code} (70%) + {portal.project_code} (40%) = 110%')
print(f'  client@   : {portal.project_code}, {supply.project_code}')
print('  head@     : all projects via Engineering M:N links')

