"""Cleanup leftover smoke task + verify Department Head due-date on an in-scope task.

Run: python scripts/fix_smoke_leftovers.py
"""
import os
import sys
from datetime import date

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from django.test import Client  # noqa: E402

from accounts.models import User  # noqa: E402
from projects.models import Project  # noqa: E402
from tasks.models import Task  # noqa: E402

# --- 1. delete leftover smoke task ------------------------------------------
leftover = Task.objects.filter(title__icontains='SMOKE')
for t in leftover:
    print(f'deleting leftover {t.task_code} on {t.project.project_code}')
    t.delete()

# --- 2. who can see what -----------------------------------------------------
head = User.objects.filter(email__icontains='head').first()
print(f'head user: {head.email} role={head.role.name if head.role else None} dept={head.department_id}')

from api.views import scoped_projects_for  # noqa: E402

scope = scoped_projects_for(head)
if scope is None:
    print('head scope: ALL projects')
else:
    print(f'head scope: {[p.project_code for p in scope]}')

# --- 3. head patches due-date on a project-003 task (in scope) ---------------
c = Client(SERVER_NAME='127.0.0.1')
resp = c.post('/api/auth/login/', data={'email': head.email, 'password': 'head123'},
              content_type='application/json')
token = resp.json()['token']
h = {'HTTP_AUTHORIZATION': f'Token {token}'}

task = Task.objects.filter(project__project_code__startswith='AZ-Proj-003').first()
orig_due = task.due_date.isoformat() if task.due_date else None
resp = c.patch(f'/api/tasks/{task.id}/due-date/', data={'due_date': '2026-12-31'},
               content_type='application/json', **h)
print(f'head due-date on {task.task_code}: HTTP {resp.status_code} -> {resp.json()}')

# restore original date
if resp.status_code == 200 and orig_due:
    c.patch(f'/api/tasks/{task.id}/due-date/', data={'due_date': orig_due},
            content_type='application/json', **h)
    print(f'restored to {orig_due}')

# --- 4. project completion percentages after cleanup -------------------------
for p in Project.objects.order_by('project_code'):
    total = p.tasks.count()
    done = p.tasks.filter(status='Completed').count()
    print(f'{p.project_code}: stored={p.completion_percentage}% recomputed='
          f'{round(done * 100.0 / total, 2) if total else 0.0}% ({done}/{total})')
