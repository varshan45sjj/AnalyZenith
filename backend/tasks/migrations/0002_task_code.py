"""Add the standard task business ID: AZ-TSK-<PROJ_ID_NO>-<TSK_ID_NO>-<YYYYMMDD>.

The column is added without the UNIQUE constraint first so existing rows can be
backfilled, then tightened to UNIQUE afterwards (MySQL cannot add a unique
index over a column that is still full of duplicate defaults).
Depends on the projects renumbering migration so task codes reference the
final project ID numbers.
"""
from django.db import migrations, models


def project_id_no(project_code):
    if not project_code:
        return '000'
    parts = project_code.split('-')
    if len(parts) >= 3 and parts[0].lower() == 'az' and parts[1].lower() == 'proj' and parts[2].isdigit():
        return parts[2].zfill(3)
    digits = ''.join(ch for ch in project_code if ch.isdigit())
    return digits.zfill(3) if digits else '000'


def backfill_task_codes(apps, schema_editor):
    Task = apps.get_model('tasks', 'Task')
    # Sequence per project in creation order; project numbers come from the
    # (already renumbered) project table.
    seq_by_project = {}
    for task in Task.objects.order_by('created_at', 'id').iterator():
        if task.task_code:
            continue
        project_code = ''
        if task.project_id:
            project_code = getattr(task.project, 'project_code', '') or ''
        seq = seq_by_project.get(task.project_id, 0) + 1
        seq_by_project[task.project_id] = seq
        created = task.created_at.strftime('%Y%m%d') if task.created_at else '19700101'
        task.task_code = f'AZ-TSK-{project_id_no(project_code)}-{seq:03d}-{created}'
        task.save(update_fields=['task_code'])


class Migration(migrations.Migration):

    dependencies = [
        ('tasks', '0001_initial'),
        ('projects', '0002_auto_generated_project_codes'),
    ]

    operations = [
        migrations.AddField(
            model_name='task',
            name='task_code',
            field=models.CharField(blank=True, default='', max_length=45),
        ),
        migrations.RunPython(backfill_task_codes, migrations.RunPython.noop),
        migrations.AlterField(
            model_name='task',
            name='task_code',
            field=models.CharField(blank=True, default='', max_length=45, unique=True),
        ),
    ]
