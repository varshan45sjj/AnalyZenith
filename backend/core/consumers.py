"""Authenticated WebSocket endpoint for real-time live sync (item 7).

Token auth: the SPA connects to `/ws/live-updates/?token=<DRF token>`.
Each user joins RBAC-safe broadcast groups at connect time:

    user_<user_id>          — always (own notifications, profile, settings)
    global_updates          — internal roles only (never Clients)
    department_<dept_id>    — own department (roster/status updates)
    project_<project_id>    — every project the RBAC scope matrix allows
                              (Admin → all; Manager/Dept Head/Employee → their
                              scope). Clients join NONE of these — they only
                              ever receive their own user_<id> stream.

Payloads are routed by `core.realtime.broadcast_event()` to those groups, so
a user outside a project (or a Client on a restricted payload) never receives
it — enforcement is by group membership decided server-side at connect.
"""
import logging

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.contrib.auth.models import AnonymousUser
from django.db.models import Q
from channels.middleware import BaseMiddleware
from django.utils.text import Truncator
from urllib.parse import parse_qs

log = logging.getLogger(__name__)


def _project_ids_for(user):
    """Project UUIDs visible to `user` (mirrors api.views.scoped_projects_for)."""
    from projects.models import Project

    role = user.role.name if user.role_id else None
    if role is None or role == 'Admin':
        return [str(pk) for pk in Project.objects.values_list('id', flat=True)]
    if role == 'Client':
        return [str(pk) for pk in Project.objects.filter(client=user).values_list('id', flat=True)]

    scope = Q()
    if role == 'Manager':
        scope |= Q(manager=user)
    if role in ('Manager', 'Department Head', 'Employee'):
        scope |= Q(resource_allocations__user=user)
    if role == 'Department Head' and user.department_id:
        scope |= Q(project_departments__department=user.department)
    if role == 'Employee':
        scope |= Q(tasks__assignee=user)
    if not scope:
        return []
    return [str(pk) for pk in Project.objects.filter(scope).distinct().values_list('id', flat=True)]


class TokenAuthMiddleware(BaseMiddleware):
    """Attach `scope['user']` from the `?token=` DRF token on the WS URL."""

    async def __call__(self, scope, receive, send):
        from rest_framework.authtoken.models import Token

        if scope.get('type') == 'websocket':
            query = parse_qs(scope.get('query_string', b'').decode())
            token_key = (query.get('token') or [None])[0]
            scope['user'] = AnonymousUser()
            if token_key:
                try:
                    token = await database_sync_to_async(
                        Token.objects.select_related('user').get
                    )(key=token_key)
                    scope['user'] = token.user
                except Token.DoesNotExist:
                    pass
        return await super().__call__(scope, receive, send)


class LiveUpdatesConsumer(AsyncJsonWebsocketConsumer):
    """Fan-out channel for structured `{type, entity, action, …}` events."""

    async def connect(self):
        user = self.scope.get('user')
        if user is None or not user.is_authenticated or not user.is_active:
            await self.close(code=4001)  # unauthorized
            return

        self.user = user
        role = await database_sync_to_async(lambda: user.role.name if user.role_id else None)()
        project_ids = await database_sync_to_async(_project_ids_for)(user)

        groups = [f'user_{user.id}']
        if role != 'Client':
            # Clients get STRICTLY their own stream: notifications only. They
            # never join global/department/project groups, so task, budget,
            # roster and other internal payloads cannot reach them.
            groups.append('global_updates')
            if user.department_id:
                groups.append(f'department_{user.department_id}')
            groups += [f'project_{pid}' for pid in project_ids]

        self.joined = groups
        for group in groups:
            await self.channel_layer.group_add(group, self.channel_name)
        await self.accept()
        await self.send_json({
            'type': 'connected',
            'user_id': str(user.id),
            'role': role,
            'projects': len(project_ids),
        })

    async def disconnect(self, code):
        for group in getattr(self, 'joined', []):
            await self.channel_layer.group_discard(group, self.channel_name)

    async def broadcast(self, event):
        """channel-layer message type → raw JSON frame for the browser."""
        await self.send_json(event['payload'])
