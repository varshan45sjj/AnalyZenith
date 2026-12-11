"""Standalone probe: python scripts/probe_sample.py"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from notifications.models import Notification  # noqa: E402
from projects.models import Project  # noqa: E402
from tasks.models import Task  # noqa: E402

print('=== projects ===')
for p in Project.objects.order_by('created_at'):
    print(f'{p.project_code} created={p.created_at} name={p.name!r} pct={p.completion_percentage} tasks={p.tasks.count()}')

print('=== Sample project notifications ===')
s = Project.objects.filter(project_code__startswith='AZ-Proj-004').first()
if s:
    for n in Notification.objects.filter(project=s).order_by('created_at'):
        print(f'  {n.created_at} -> recipient={n.recipient_id} {n.title!r}')
    print(f'  (total {Notification.objects.filter(project=s).count()})')
else:
    print('  Sample project not found!')

print('=== leftover smoke task ===')
t = Task.objects.filter(title__icontains='SMOKE')
for t in t:
    print(f'  {t.task_code} {t.title!r} created={t.created_at}')
