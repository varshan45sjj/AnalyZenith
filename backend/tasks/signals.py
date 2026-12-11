"""Dynamic project completion: completion_percentage = (completed / total) * 100.

Recomputed on every Task post_save and post_delete — i.e. whenever a task is
created, assigned, updated, completed or deleted — so the stored value on
projects_project is always current. QuerySet.update() is used to persist so the
recalculation never re-enters save()/signals.
"""
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from projects.models import Project

from .models import Task


def refresh_project_completion(project_id):
    """Persist completion_percentage for one project (0.0 when no tasks)."""
    if not project_id:
        return
    total = Task.objects.filter(project_id=project_id).count()
    done = Task.objects.filter(project_id=project_id, status=Task.Status.COMPLETED).count()
    pct = round(done * 100.0 / total, 2) if total else 0.0
    Project.objects.filter(pk=project_id).update(completion_percentage=pct)


@receiver(post_save, sender=Task)
def task_post_save(sender, instance, **kwargs):
    refresh_project_completion(instance.project_id)


@receiver(post_delete, sender=Task)
def task_post_delete(sender, instance, **kwargs):
    refresh_project_completion(instance.project_id)
