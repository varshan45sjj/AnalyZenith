from django.db import migrations, models
class Migration(migrations.Migration):
    dependencies = [('tasks','0004_task_checklist_taskattachment')]
    operations = [
        migrations.AddField(model_name='task', name='progress_pct', field=models.PositiveSmallIntegerField(default=0)),
        migrations.AlterField(model_name='task', name='status', field=models.CharField(choices=[('To Do','To Do'),('In Progress','In Progress'),('Blocked','Blocked'),('In Review','In Review'),('Review','Review'),('Completed','Completed')], default='To Do', max_length=25)),
    ]
