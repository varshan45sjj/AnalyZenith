"""Dynamic denormalizations driven by Task writes.

- projects_project.completion_percentage = (completed / total) * 100
- accounts_user.performance_pct = round(completed / assigned * 100)

Recomputed on every Task pre_save/post_save/post_delete — i.e. whenever a task
is created, assigned, status-changed, completed or deleted — so the stored
values are always current. QuerySet.update() is used to persist so the
recalculation never re-enters save()/signals.
"""
from django.db.models.signals import post_delete, post_save, pre_save
from django.dispatch import receiver

from accounts.models import User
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


def refresh_user_performance(user_id):
    """Persist performance_pct for one user (0 when they have no tasks).

    Same formula the Team roster used to compute on the fly:
    round((completed / assigned) * 100).
    """
    if not user_id:
        return
    assigned = Task.objects.filter(assignee_id=user_id).count()
    done = Task.objects.filter(assignee_id=user_id, status=Task.Status.COMPLETED).count()
    pct = round((done / assigned) * 100) if assigned else 0
    User.objects.filter(pk=user_id).update(performance_pct=pct)


@receiver(pre_save, sender=Task)
def task_pre_save(sender, instance, **kwargs):
    # Remember the assignee currently in the row so a transfer can refresh
    # BOTH the old and the new assignee's stored performance.
    instance._prev_assignee_id = None
    if not instance._state.adding:
        instance._prev_assignee_id = (
            Task.objects.filter(pk=instance.pk).values_list('assignee_id', flat=True).first()
        )


@receiver(post_save, sender=Task)
def task_post_save(sender, instance, **kwargs):
    refresh_project_completion(instance.project_id)
    # Progress/due-date-only saves (update_fields) cannot change performance —
    # skip the two COUNT queries unless assignee or status is in play.
    update_fields = kwargs.get('update_fields')
    if update_fields is None or {'assignee', 'status'} & set(update_fields):
        prev = getattr(instance, '_prev_assignee_id', None)
        for uid in {prev, instance.assignee_id}:
            refresh_user_performance(uid)


@receiver(post_delete, sender=Task)
def task_post_delete(sender, instance, **kwargs):
    refresh_project_completion(instance.project_id)
    refresh_user_performance(instance.assignee_id)
