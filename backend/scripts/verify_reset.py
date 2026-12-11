"""Quick post-reset verification: logins work, API serves an empty workspace.

Run: python scripts/verify_reset.py
"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from django.test import Client  # noqa: E402

from accounts.models import Department, Role, User  # noqa: E402
from projects.models import Project  # noqa: E402
from tasks.models import Task  # noqa: E402

print(f'users={User.objects.count()} projects={Project.objects.count()} '
      f'tasks={Task.objects.count()} roles={Role.objects.count()} '
      f'departments={Department.objects.count()}')

c = Client()
for email, password, want_role in [
    ('rajeshwari.iyer@analyzenith.com', 'Admin@1234', 'Admin'),
    ('arjun.mehta@analyzenith.com', 'Manager@1234', 'Manager'),
    ('kavya.nair@analyzenith.com', 'Manager@1234', 'Manager'),
    ('vikram.s@analyzenith.com', 'DeptHead@1234', 'Department Head'),
    ('meera.deshmukh@analyzenith.com', 'DeptHead@1234', 'Department Head'),
    ('karthik.rajan@analyzenith.com', 'Emp@1234', 'Employee'),
    ('priya.kapoor@analyzenith.com', 'Emp@1234', 'Employee'),
    ('rohan.kulkarni@analyzenith.com', 'Emp@1234', 'Employee'),
    ('ananya.sharma@analyzenith.com', 'Emp@1234', 'Employee'),
    ('siddharth.menon@analyzenith.com', 'Emp@1234', 'Employee'),
    ('david.chen@acmecorp.com', 'Client@1234', 'Client'),
    ('sarah.jenkins@globex.com', 'Client@1234', 'Client'),
]:
    r = c.post('/api/auth/login/', data=f'{{"email":"{email}","password":"{password}"}}',
               content_type='application/json', HTTP_HOST='127.0.0.1')
    body = r.json() if r.status_code == 200 else {}
    role = (body.get('user') or {}).get('role')
    status = 'OK ' if (r.status_code == 200 and role == want_role) else 'FAIL'
    print(f'  [{status}] {email:<36} -> {r.status_code} {role}')

# old credentials must be gone
for email in ['admin@azcorp.io', 'employee@azcorp.io', 'client@azcorp.io']:
    r = c.post('/api/auth/login/', data=f'{{"email":"{email}","password":"admin123"}}',
               content_type='application/json', HTTP_HOST='127.0.0.1')
    print(f'  [{"OK " if r.status_code != 200 else "FAIL"}] old {email} rejected ({r.status_code})')

# empty workspace endpoints
r = c.post('/api/auth/login/', data='{"email":"rajeshwari.iyer@analyzenith.com","password":"Admin@1234"}',
           content_type='application/json', HTTP_HOST='127.0.0.1')
tok = r.json()['token']
h = {'Authorization': f'Token {tok}'}
projs = c.get('/api/projects/', headers=h, HTTP_HOST='127.0.0.1').json()
tasks = c.get('/api/tasks/', headers=h, HTTP_HOST='127.0.0.1').json()
print(f'  projects endpoint: {len(projs)} row(s); tasks endpoint: {len(tasks)} row(s)')

# new project fields are exposed for the Project Details page
if projs:
    p = projs[0]
    print('  project keys ok:',
          all(k in p for k in ('description', 'objectives', 'requirements_doc_blob', 'client_email')))
print('VERIFY DONE')
