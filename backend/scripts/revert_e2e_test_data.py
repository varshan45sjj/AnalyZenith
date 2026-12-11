"""Revert seed data mutated during the frontend E2E sweep (Dec 9).

Restores:
  - AZ-TSK-003-003-20261204: Completed -> In Review (+ deletes the
    TaskCompletionReport with commit 9f4e2b8 created by the test)
  - AZ-TSK-001-001-20261208 due_date 2026-12-30 -> 2026-12-25
  - AZ-Proj-004-20261208 target_end_date 2027-06-30 -> 2027-03-08
  - the test comment "Frontend wiring verified end-to-end ..."
  - all notifications created 2026-12-09 (smoke run + E2E test artifacts)

Run: python scripts/revert_e2e_test_data.py
"""
import os
import sys
from datetime import date

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from projects.models import Project  # noqa: E402
from tasks.models import Task, TaskComment, TaskCompletionReport  # noqa: E402
from notifications.models import Notification  # noqa: E402

# --- 1. test comment ----------------------------------------------------------
test_comments = TaskComment.objects.filter(body__startswith='Frontend wiring verified')
for c in test_comments:
    print(f'deleting test comment on {c.task.task_code} by {c.author}')
    c.delete()

# --- 2. completion report + status revert -------------------------------------
report = TaskCompletionReport.objects.filter(git_commit_id='9f4e2b8').first()
if report:
    print(f'deleting completion report {report.git_commit_id} on {report.task.task_code}')
    report.delete()

task = Task.objects.filter(task_code='AZ-TSK-003-003-20261204').first()
if task and task.status == 'Completed':
    task.status = 'In Review'
    task.save(update_fields=['status'])  # post_save -> completion_percentage refresh
    print(f'{task.task_code} status -> In Review')

# --- 3. due dates -------------------------------------------------------------
t1 = Task.objects.filter(task_code='AZ-TSK-001-001-20261208').first()
if t1 and str(t1.due_date) == '2026-12-30':
    t1.due_date = date(2026, 12, 25)
    t1.save(update_fields=['due_date'])
    print(f'{t1.task_code} due_date -> 2026-12-25')

p = Project.objects.filter(project_code='AZ-Proj-004-20261208').first()
if p and str(p.target_end_date) == '2027-06-30':
    p.target_end_date = date(2027, 3, 8)
    p.save(update_fields=['target_end_date'])
    print(f'{p.project_code} target_end_date -> 2027-03-08')

# --- 4. today's test notifications --------------------------------------------
deleted, _ = Notification.objects.filter(created_at__date=date(2026, 12, 9)).delete()
print(f'deleted {deleted} notifications created 2026-12-09 (test artifacts)')

# --- 5. verify stored vs recomputed completion --------------------------------
for pr in Project.objects.order_by('project_code'):
    total = pr.tasks.count()
    done = pr.tasks.filter(status='Completed').count()
    recomputed = round(done * 100.0 / total, 2) if total else 0.0
    flag = 'OK' if abs(pr.completion_percentage - recomputed) < 0.01 else 'MISMATCH'
    print(f'{pr.project_code}: stored={pr.completion_percentage}% recomputed={recomputed}% ({done}/{total}) [{flag}]')

print('REVERT DONE')
