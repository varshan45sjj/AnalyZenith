"""Real-time event broadcast for the live-sync WebSocket (item 7).

`broadcast_event()` fans a structured event out to RBAC-safe channel-layer
groups. Signal receivers below hook Django `post_save` / `post_delete` and
call it through `transaction.on_commit`, so events fire only after the DB
write is durable and a broadcast failure can never break the write itself.

Group routing (membership decided in core.consumers at connect):

    scope='project'  → project_<project_id> (+ any user_ids/department)
    scope='user'     → user_<id> only (notifications, own-profile changes)
    scope='global'   → global_updates (internal roles only, never Clients)
                       + user_<id> + department_<dept>
"""
import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction

log = logging.getLogger(__name__)


def broadcast_event(event_type, entity, action, project_id=None,
                    payload=None, user_ids=None, department_id=None,
                    scope='project'):
    """Best-effort structured broadcast — never raises into the caller."""
    def _send():
        try:
            layer = get_channel_layer()
            if layer is None:
                return
            message = {
                'type': 'broadcast',
                'payload': {
                    'type': event_type,
                    'entity': entity,
                    'action': action,
                    'project_id': str(project_id) if project_id else None,
                    'payload': payload or {},
                },
            }
            groups = set()
            if scope == 'project' and project_id:
                groups.add(f'project_{project_id}')
            elif scope == 'global':
                groups.add('global_updates')
            if department_id:
                groups.add(f'department_{department_id}')
            for uid in (user_ids or []):
                groups.add(f'user_{uid}')
            if not groups:
                return
            for group in groups:
                async_to_sync(layer.group_send)(group, message)
        except Exception:  # broadcast must never break the write
            log.debug('live-sync broadcast failed for %s', event_type, exc_info=True)

    transaction.on_commit(_send)


# ── Signal receivers ───────────────────────────────────────────────────────
def _str(value):
    return str(value) if value is not None else None


def _task_payload(task):
    return {
        'id': _str(task.id),
        'task_code': task.task_code,
        'title': task.title,
        'status': task.status,
        'progress_pct': task.progress_pct,
        'assignee_id': _str(task.assignee_id),
        'due_date': task.due_date.isoformat() if task.due_date else None,
    }


def connect_signals():
    """Wire every receiver (called once from ApiConfig.ready())."""
    from accounts.models import Attendance, User
    from finance.models import Budget, CostHistory, Expense, ExtraFundsRequest
    from notifications.models import Notification
    from projects.models import Project, ProjectDocument
    from resources.models import ResourceAllocation
    from tasks.models import (Milestone, Task, TaskAttachment, TaskComment,
                              TaskCompletionReport, TaskDependency)
    from django.db.models.signals import post_delete, post_save

    # ── Tasks ──────────────────────────────────────────────────────────────
    def task_saved(sender, instance, created, **kwargs):
        broadcast_event(
            'task_created' if created else 'task_updated', 'task',
            'created' if created else 'updated',
            project_id=instance.project_id, payload=_task_payload(instance),
            user_ids=[u for u in (instance.assignee_id, instance.created_by_id) if u],
        )

    def task_deleted(sender, instance, **kwargs):
        broadcast_event('task_updated', 'task', 'deleted',
                        project_id=instance.project_id,
                        payload={'id': _str(instance.id),
                                 'task_code': instance.task_code})

    def comment_saved(sender, instance, created, **kwargs):
        if not created:
            return
        broadcast_event('comment_posted', 'task_comment', 'created',
                        project_id=instance.task.project_id,
                        payload={'id': _str(instance.id),
                                 'task_id': _str(instance.task_id)},
                        user_ids=[instance.task.assignee_id,
                                  instance.task.created_by_id])

    def attachment_saved(sender, instance, created, **kwargs):
        if not created:
            return
        broadcast_event('task_updated', 'task_attachment', 'created',
                        project_id=instance.task.project_id,
                        payload={'kind': 'attachment',
                                 'task_id': _str(instance.task_id),
                                 'id': _str(instance.id)})

    def dependency_saved(sender, instance, created, **kwargs):
        if not created:
            return
        broadcast_event('task_updated', 'task_dependency', 'created',
                        project_id=instance.task.project_id,
                        payload={'kind': 'dependency',
                                 'task_id': _str(instance.task_id),
                                 'id': _str(instance.id)})

    def completion_saved(sender, instance, created, **kwargs):
        if not created:
            return
        broadcast_event('completion_report_submitted', 'completion_report',
                        'created', project_id=instance.task.project_id,
                        payload={'task_id': _str(instance.task_id),
                                 'git_commit_id': instance.git_commit_id,
                                 'git_commit_url': instance.git_commit_url or ''},
                        user_ids=[instance.task.assignee_id,
                                  instance.task.created_by_id])

    def milestone_saved(sender, instance, created, **kwargs):
        broadcast_event('milestone_updated', 'milestone',
                        'created' if created else 'updated',
                        project_id=getattr(instance, 'project_id', None),
                        payload={'id': _str(instance.id),
                                 'title': getattr(instance, 'title', '')})

    # ── Projects ───────────────────────────────────────────────────────────
    def project_saved(sender, instance, created, **kwargs):
        broadcast_event('project_created' if created else 'project_updated',
                        'project', 'created' if created else 'updated',
                        project_id=instance.id,
                        payload={'id': _str(instance.id),
                                 'project_code': instance.project_code,
                                 'name': instance.name,
                                 'status': instance.status,
                                 'completion_percentage': instance.completion_percentage})

    def document_saved(sender, instance, created, **kwargs):
        if not created:
            return
        broadcast_event('project_updated', 'project_document', 'created',
                        project_id=instance.project_id,
                        payload={'kind': 'requirements_attached'
                                 if instance.doc_type == 'Requirement' else 'document',
                                 'doc_type': instance.doc_type,
                                 'title': instance.title})

    # ── Budget & finance ───────────────────────────────────────────────────
    def budget_saved(sender, instance, created, **kwargs):
        broadcast_event('budget_updated', 'budget',
                        'created' if created else 'updated',
                        project_id=instance.project_id,
                        payload={'id': _str(instance.id),
                                 'total_amount': str(instance.total_amount)})

    def expense_saved(sender, instance, created, **kwargs):
        pid = instance.budget.project_id if instance.budget_id else None
        broadcast_event('budget_updated', 'expense',
                        'created' if created else 'updated', project_id=pid,
                        payload={'id': _str(instance.id),
                                 'amount': str(instance.amount)})

    def extra_funds_saved(sender, instance, created, **kwargs):
        pid = instance.budget.project_id if instance.budget_id else None
        broadcast_event('budget_updated', 'extra_funds_request',
                        'created' if created else 'updated', project_id=pid,
                        payload={'id': _str(instance.id),
                                 'status': getattr(instance, 'status', None)})

    def cost_history_saved(sender, instance, created, **kwargs):
        if not created:
            return
        broadcast_event('budget_updated', 'cost_history', 'created',
                        project_id=instance.project_id,
                        payload={'id': _str(instance.id)})

    # ── Users, team & settings ─────────────────────────────────────────────
    def user_saved(sender, instance, created, **kwargs):
        broadcast_event('user_updated', 'user',
                        'created' if created else 'updated',
                        scope='global', department_id=instance.department_id,
                        user_ids=[instance.id],
                        payload={'id': _str(instance.id),
                                 'full_name': instance.full_name,
                                 'availability': instance.availability,
                                 'avatar_url': instance.avatar_blob_path or None,
                                 'is_active': instance.is_active,
                                 'role_id': _str(instance.role_id)})

    def attendance_saved(sender, instance, created, **kwargs):
        broadcast_event('user_updated', 'attendance',
                        'created' if created else 'updated',
                        scope='global', user_ids=[instance.user_id],
                        payload={'user_id': _str(instance.user_id),
                                 'status': instance.status})

    def allocation_saved(sender, instance, created, **kwargs):
        broadcast_event('allocation_updated', 'resource_allocation',
                        'created' if created else 'updated',
                        project_id=instance.project_id,
                        user_ids=[instance.user_id],
                        payload={'id': _str(instance.id),
                                 'user_id': _str(instance.user_id),
                                 'workload_pct': instance.workload_pct})

    def notification_saved(sender, instance, created, **kwargs):
        if not created:
            return
        broadcast_event('notification_created', 'notification', 'created',
                        scope='user', user_ids=[instance.recipient_id],
                        payload={'id': _str(instance.id),
                                 'title': instance.title,
                                 'category': instance.category,
                                 'link_url': instance.link_url or '/notifications'})

    for model, handler in (
        (Task, task_saved), (TaskComment, comment_saved),
        (TaskAttachment, attachment_saved), (TaskDependency, dependency_saved),
        (TaskCompletionReport, completion_saved), (Milestone, milestone_saved),
        (Project, project_saved), (ProjectDocument, document_saved),
        (Budget, budget_saved), (Expense, expense_saved),
        (ExtraFundsRequest, extra_funds_saved), (CostHistory, cost_history_saved),
        (User, user_saved), (Attendance, attendance_saved),
        (ResourceAllocation, allocation_saved),
        (Notification, notification_saved),
    ):
        post_save.connect(handler, sender=model, dispatch_uid=f'rt_save_{model.__name__}')

    post_delete.connect(task_deleted, sender=Task, dispatch_uid='rt_del_Task')
