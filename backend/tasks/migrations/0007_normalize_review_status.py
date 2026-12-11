from django.db import migrations
def normalize_review(apps, schema_editor):
    Task = apps.get_model('tasks','Task')
    Task.objects.filter(status='Review').update(status='In Review')
class Migration(migrations.Migration):
    dependencies = [('tasks','0006_completion_report_file_taskactivity')]
    operations = [migrations.RunPython(normalize_review, migrations.RunPython.noop)]
