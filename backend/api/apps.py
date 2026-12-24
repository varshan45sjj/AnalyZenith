from django.apps import AppConfig


class ApiConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'api'

    def ready(self):
        # Real-time live sync: post_save/post_delete → WebSocket broadcast
        # (item 7). Import is idempotent (module-level connect guard lives in
        # core.realtime via dispatch_uid).
        from core.realtime import connect_signals
        connect_signals()
