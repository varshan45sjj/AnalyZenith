"""Standardize project business IDs to AZ-Proj-<NNN>-<YYYYMMDD>.

- project_code becomes optional at the DB level (auto-minted in Project.save()).
- Existing legacy codes (e.g. AZ-101) are renumbered in creation order so the
  whole table conforms to the standard format. New-style codes never collide
  with legacy 'AZ-NNN' codes, so the rewrite is safe under the UNIQUE index.
"""
from django.db import migrations, models


def renumber_projects(apps, schema_editor):
    Project = apps.get_model('projects', 'Project')
    seq = 0
    qs = Project.objects.all().order_by('created_at', 'id')
    for project in qs.iterator():
        code = project.project_code or ''
        parts = code.split('-')
        already_standard = (
            len(parts) >= 4 and parts[0].upper() == 'AZ' and parts[1].lower() == 'proj' and parts[2].isdigit()
        )
        if already_standard:
            seq = max(seq, int(parts[2]))
            continue
        seq += 1
        created = project.created_at.strftime('%Y%m%d') if project.created_at else '19700101'
        new_code = f'AZ-Proj-{seq:03d}-{created}'
        while Project.objects.filter(project_code=new_code).exclude(pk=project.pk).exists():
            seq += 1
            new_code = f'AZ-Proj-{seq:03d}-{created}'
        project.project_code = new_code
        project.save(update_fields=['project_code'])


class Migration(migrations.Migration):

    dependencies = [
        ('projects', '0001_initial'),
    ]

    operations = [
        migrations.AlterField(
            model_name='project',
            name='project_code',
            field=models.CharField(blank=True, default='', max_length=30, unique=True),
        ),
        migrations.RunPython(renumber_projects, migrations.RunPython.noop),
    ]
