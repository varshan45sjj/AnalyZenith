from django.contrib import admin

from .models import Notification


@admin.register(Notification)
class NotificationAdmin(admin.ModelAdmin):
    list_display = ('created_at', 'recipient', 'category', 'title', 'is_read', 'project')
    list_filter = ('category', 'is_read', 'created_at')
    search_fields = ('title', 'body', 'recipient__full_name', 'project__name')
    autocomplete_fields = ('recipient', 'project')
    ordering = ('-created_at',)
    readonly_fields = ('created_at',)
