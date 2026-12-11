"""One-off cleanup: drop removed messaging/ai_engine tables + backfill
projects_project.completion_percentage from current task states.

Run: Get-Content scripts/drop_removed_apps.py | python manage.py shell
"""
from django.db import connection

from projects.models import Project
from tasks.signals import refresh_project_completion

REMOVED_TABLES = [
    # children before parents (FK → messaging_chatchannel)
    'messaging_channelmember',
    'messaging_message',
    'messaging_chatchannel',
    'ai_engine_aiinsight',
]

with connection.cursor() as cursor:
    for table in REMOVED_TABLES:
        cursor.execute(f'DROP TABLE IF EXISTS {table}')
        print(f'dropped {table}')

for pk in Project.objects.values_list('pk', flat=True):
    refresh_project_completion(pk)
    p = Project.objects.get(pk=pk)
    print(f'{p.project_code}: {p.completion_percentage}% '
          f'({p.tasks.filter(status="Completed").count()}/{p.tasks.count()} tasks)')

print('done')
