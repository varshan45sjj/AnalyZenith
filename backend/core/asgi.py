"""
ASGI config for core project — HTTP + WebSocket (live updates).

The HTTP side is the plain Django app; the WebSocket side exposes the
authenticated `/ws/live-updates/` endpoint (item 7). Auth uses the same DRF
token the SPA already holds, passed as `?token=<key>`.
"""

import os

from django.core.asgi import get_asgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')

django_asgi_app = get_asgi_application()

from channels.routing import ProtocolTypeRouter, URLRouter  # noqa: E402
from django.urls import path  # noqa: E402

from core.consumers import LiveUpdatesConsumer, TokenAuthMiddleware  # noqa: E402

application = ProtocolTypeRouter({
    'http': django_asgi_app,
    'websocket': TokenAuthMiddleware(
        URLRouter([
            path('ws/live-updates/', LiveUpdatesConsumer.as_asgi()),
        ]),
    ),
})
