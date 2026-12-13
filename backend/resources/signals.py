"""Stored accounts_user.workload_pct — sum of the user's active allocations.

Recomputed on every ResourceAllocation post_save/post_delete (create, edit,
deactivation, delete), together with the affected project's stored
departments_involved. QuerySet.update() persists so receivers never re-enter
save()/signals.
"""
from django.db.models import Sum
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from accounts.models import User
from projects.signals import refresh_project_departments

from .models import ResourceAllocation


def refresh_user_workload(user_id):
    """Persist workload_pct for one user (0 when they have no allocations).

    Raw sum of active allocations — may exceed 100 (over-allocation), which is
    what MyProjectsView's workload_warning flags.
    """
    if not user_id:
        return
    total = ResourceAllocation.objects.filter(
        user_id=user_id, is_active=True,
    ).aggregate(total=Sum('workload_pct'))['total'] or 0
    User.objects.filter(pk=user_id).update(workload_pct=total)


@receiver(post_save, sender=ResourceAllocation)
def allocation_post_save(sender, instance, **kwargs):
    refresh_user_workload(instance.user_id)
    refresh_project_departments(instance.project_id)


@receiver(post_delete, sender=ResourceAllocation)
def allocation_post_delete(sender, instance, **kwargs):
    refresh_user_workload(instance.user_id)
    refresh_project_departments(instance.project_id)
