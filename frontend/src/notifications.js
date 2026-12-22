// =========================================================
// Notifications Center — API-driven feed helpers
// GET  /api/notifications/?mine=true
// POST /api/notifications/<id>/mark-read/   {is_read}
// POST /api/notifications/mark-all-read/
// =========================================================
import { getRequest, postRequest } from './api';

// link_url → in-app page + button label
const TARGET_BY_LINK = {
  '/task': 'task',
  '/project': 'project',
  '/budget': 'budget',
  '/team': 'team',
  '/reports': 'reports',
  '/notifications': 'notifications',
};
const LABEL_BY_LINK = {
  '/task': 'Open Task',
  '/project': 'Open Project',
  '/budget': 'Open Budget',
  '/team': 'Open Team',
  '/reports': 'Open Reports',
  '/notifications': 'View Notifications',
};

// Deep links carry the entity id: /tasks/<uuid>, /team/<uuid>
const DEEP_TASK = /^\/tasks\/([0-9a-f-]{36})$/i;
const DEEP_TEAM = /^\/team\/([0-9a-f-]{36})$/i;

/** link_url → navigate() target (object target = page + detail id). */
function targetFor(link) {
  const t = typeof link === 'string' ? link.trim() : '';
  const task = DEEP_TASK.exec(t);
  if (task) return { page: 'task', id: task[1] };
  const team = DEEP_TEAM.exec(t);
  if (team) return { page: 'team', id: team[1] };
  return TARGET_BY_LINK[t] || 'notifications';
}

/** Button label for the resolved target. */
function labelFor(link) {
  const t = typeof link === 'string' ? link.trim() : '';
  if (DEEP_TASK.test(t)) return 'Open Task';
  if (DEEP_TEAM.test(t)) return 'Open Profile';
  return LABEL_BY_LINK[t] || 'Open Notification';
}

/** Relative timestamp: "just now", "12m ago", "3h ago", "2d ago", "Dec 1". */
export function relTime(iso) {
  if (!iso) return '';
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** notifications_notification row → the shape the UI renders. */
export function mapNotif(n) {
  return {
    id: n.id,
    cat: n.category || 'System',
    title: n.title,
    msg: n.body,
    time: relTime(n.created_at),
    read: !!n.is_read,
    target: targetFor(n.link_url),
    link: labelFor(n.link_url),
  };
}

/** The signed-in user's feed, newest first. */
export function fetchNotifications() {
  return getRequest('/notifications/?mine=true').then((rows) =>
    (Array.isArray(rows) ? rows : rows.results || []).map(mapNotif)
  );
}

export const markNotifRead = (id, isRead = true) =>
  postRequest(`/notifications/${id}/mark-read/`, { is_read: isRead });

export const markAllNotifsRead = () => postRequest('/notifications/mark-all-read/', {});
