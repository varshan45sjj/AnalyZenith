"""Role-based notification event catalog + delivery gating (settings item 6).

`should_notify()` decides whether a notification row is created for a given
recipient. Three gates, in order:

1. **Quiet Hours** (`quiet_hours_enabled` + start/end window, wraps midnight)
   — non-critical events are suppressed while inside the window.
2. **Auto-DND while In Meeting** (`dnd_in_meeting`, default True) — when the
   user's live status is `In Meeting`, non-critical events are suppressed.
3. **Role-based event toggles** (`event_preferences` JSON) — only the keys
   listed for the recipient's role are honoured; an event whose key is not in
   the role's catalog (or missing from the stored dict) is always delivered.

`System` category notifications are treated as critical: quiet hours / DND
never suppress them (their own `system_alerts` toggle still applies).
"""
from datetime import time as dtime

from django.utils import timezone

# ── Event catalogs (exactly the lists from the spec) ───────────────────────
ROLE_EVENTS = {
    'Admin': [
        ('new_user_registrations', 'New user registrations'),
        ('access_requests', 'Access requests'),
        ('role_changes', 'Role changes'),
        ('system_alerts', 'System alerts'),
        ('account_status_changes', 'Account status changes'),
    ],
    'Manager': [
        ('project_updates', 'Project updates'),
        ('budget_requests', 'Budget / extra-funds requests'),
        ('approval_requests', 'Approval requests'),
        ('project_delays', 'Project delays'),
        ('deployment_alerts', 'Deployment alerts'),
    ],
    'Department Head': [
        ('department_task_updates', 'Department task updates'),
        ('employee_blockers', 'Employee blockers'),
        ('task_review_requests', 'Task review requests'),
        ('team_updates', 'Team updates'),
        ('department_alerts', 'Department alerts'),
    ],
    'Employee': [
        ('task_assignments', 'New task assignments'),
        ('deadline_reminders', 'Deadline reminders'),
        ('task_status_changes', 'Task status changes'),
        ('comment_mentions', 'Mentioned in comments'),
        ('testing_tasks', 'Assigned testing tasks'),
    ],
    'Client': [
        ('milestone_updates', 'Project milestone updates'),
        ('deliverable_submissions', 'Deliverable submissions'),
        ('approval_requests', 'Approval requests'),
        ('deployment_updates', 'Deployment updates'),
        ('project_announcements', 'Project announcements'),
    ],
}

# Title keywords → event key. First match wins; None = uncatalogued event
# (always delivered — suppression only ever applies to listed keys).
_RULES = [
    ('new user', 'new_user_registrations'),
    ('registered', 'new_user_registrations'),
    ('access request', 'access_requests'),
    ('permission', 'access_requests'),
    ('role change', 'role_changes'),
    ('role changed', 'role_changes'),
    ('account status', 'account_status_changes'),
    ('deactivat', 'account_status_changes'),
    ('activat', 'account_status_changes'),
    ('extra funds', 'budget_requests'),
    ('budget', 'budget_requests'),
    ('funds request', 'budget_requests'),
    ('approval', 'approval_requests'),
    ('delayed', 'project_delays'),
    ('due date', 'project_delays'),
    ('overdue', 'project_delays'),
    ('deployment', 'deployment_alerts'),
    ('deployed', 'deployment_alerts'),
    ('milestone', 'milestone_updates'),
    ('deliverable', 'deliverable_submissions'),
    ('announcement', 'project_announcements'),
    ('assigned', 'task_assignments'),
    ('transferred', 'task_assignments'),
    ('deadline', 'deadline_reminders'),
    ('due soon', 'deadline_reminders'),
    ('mention', 'comment_mentions'),
    ('comment', 'comment_mentions'),
    ('testing', 'testing_tasks'),
    ('test case', 'testing_tasks'),
    ('bug', 'testing_tasks'),
    ('review', 'task_review_requests'),
    ('blocker', 'employee_blockers'),
    ('stuck', 'employee_blockers'),
    ('department', 'department_alerts'),
    ('team', 'team_updates'),
    ('roster', 'team_updates'),
    ('allocation', 'team_updates'),
    ('status', 'task_status_changes'),
    ('completed', 'task_status_changes'),
    ('progress', 'task_status_changes'),
    ('project update', 'project_updates'),
    ('project', 'project_updates'),
]


def event_key_for(title, category=None):
    """Map a notification title/category to a catalog key (or None)."""
    if category == 'System':
        return 'system_alerts'
    t = (title or '').lower()
    for needle, key in _RULES:
        if needle in t:
            return key
    return None


def role_events_for(role):
    return ROLE_EVENTS.get(role, [])


def _in_quiet_hours(prefs):
    now = timezone.localtime().time()
    start = prefs.quiet_hours_start or dtime(22, 0)
    end = prefs.quiet_hours_end or dtime(7, 0)
    if start <= end:
        return start <= now < end
    return now >= start or now < end  # window wraps midnight


def should_notify(user, title, category=None):
    """True → create the notification row for `user`; False → suppress it."""
    from accounts.models import UserPreferences

    try:
        prefs = user.preferences
    except UserPreferences.DoesNotExist:
        return True

    critical = (category == 'System')

    # 1. Quiet hours (non-critical only)
    if not critical and prefs.quiet_hours_enabled and _in_quiet_hours(prefs):
        return False

    # 2. Auto-DND while In Meeting (non-critical only)
    if not critical and prefs.dnd_in_meeting and user.availability == 'In Meeting':
        return False

    # 3. Role-based event toggle
    key = event_key_for(title, category)
    if key is None:
        return True
    role = user.role.name if user.role_id else None
    if key not in {k for k, _ in role_events_for(role)}:
        return True  # not in this role's catalog → never suppressed
    if prefs.event_preferences.get(key) is False:
        return False
    return True


def prefs_payload(user):
    """GET /api/accounts/me/settings/ response shape (defaults merged in)."""
    from accounts.models import UserPreferences
    from django.conf import settings as dj_settings

    prefs, _ = UserPreferences.objects.get_or_create(user=user)
    role = user.role.name if user.role_id else None
    events = {k: prefs.event_preferences.get(k, True) for k, _ in role_events_for(role)}
    fmt = lambda t: t.strftime('%H:%M') if t else None
    return {
        'role': role,
        'availability': user.availability,
        'avatar_url': (
            dj_settings.MEDIA_URL + user.avatar_blob_path.lstrip('/')
            if user.avatar_blob_path else None
        ),
        'quiet_hours_enabled': prefs.quiet_hours_enabled,
        'quiet_hours_start': fmt(prefs.quiet_hours_start) or '22:00',
        'quiet_hours_end': fmt(prefs.quiet_hours_end) or '07:00',
        'dnd_in_meeting': prefs.dnd_in_meeting,
        'event_keys': role_events_for(role),
        'event_preferences': events,
    }
