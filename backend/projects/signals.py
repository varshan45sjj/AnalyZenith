"""Stored projects_project.departments_involved — the "Departments Involved"
column shown on Project Details.

The list is the same merge the serializer used to compute on the fly:
distinct departments of resource allocations first, then any explicit
project<->department links. Recomputed whenever either input changes, plus on
a Department rename so stored names never go stale. QuerySet.update() persists
so receivers never re-enter save()/signals.
"""
from django.db.models.signals import post_delete, post_save, pre_save
from django.dispatch import receiver

from accounts.models import Department
from resources.models import ResourceAllocation

from .models import Project, ProjectDepartment


def refresh_project_departments(project_id):
    """Persist departments_involved (ordered list of names) for one project."""
    if not project_id:
        return
    names = []
    for a in ResourceAllocation.objects.filter(project_id=project_id).select_related('department'):
        if a.department and a.department.name not in names:
            names.append(a.department.name)
    for pd in ProjectDepartment.objects.filter(project_id=project_id).select_related('department'):
        if pd.department and pd.department.name not in names:
            names.append(pd.department.name)
    Project.objects.filter(pk=project_id).update(departments_involved=names)


@receiver(post_save, sender=ProjectDepartment)
@receiver(post_delete, sender=ProjectDepartment)
def project_department_changed(sender, instance, **kwargs):
    refresh_project_departments(instance.project_id)


@receiver(pre_save, sender=Department)
def department_pre_save(sender, instance, **kwargs):
    instance._prev_name = None
    if not instance._state.adding:
        instance._prev_name = (
            Department.objects.filter(pk=instance.pk).values_list('name', flat=True).first()
        )


@receiver(post_save, sender=Department)
def department_post_save(sender, instance, **kwargs):
    # A rename rewrites the stored name inside every project's list.
    prev = getattr(instance, '_prev_name', None)
    if not prev or prev == instance.name:
        return
    for project in Project.objects.all().only('id', 'departments_involved'):
        names = project.departments_involved or []
        if prev in names:
            Project.objects.filter(pk=project.pk).update(
                departments_involved=[instance.name if n == prev else n for n in names],
            )
