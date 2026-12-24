// =========================================================
// AnalyZenith (ProjectFlow) - shared UI constants
//
// Everything that used to live here as a mock "deck" (DASH_*, TEAM_*,
// BDG_*, TSK_* detail rows, REPORT_ROWS .) has been removed: every page
// now renders only what GET /api/... returns, with an empty state when a
// list is blank. Only labels, enums and formatting helpers remain.
// =========================================================

export const PAGE_TITLES = {
  dashboard: 'Dashboard',
  project: 'Project Details',
  task: 'Task Details',
  team: 'Team Details',
  budget: 'Budget Details',
  reports: 'Reports & Analytics',
  notifications: 'Notifications Center',
  admin: 'Admin Modules',
  settings: 'Settings',
};

// Pages that stay global: no Project Scope switcher, no scope chip and no
// project segment in the breadcrumb (Dashboard, Admin, Settings, Notifications).
export const GLOBAL_PAGES = ['dashboard', 'admin', 'settings', 'notifications'];

export const ROLES = ['Manager', 'Admin', 'Department Head', 'Employee', 'Client'];

export const NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard' },
  { id: 'project', label: 'Project Details', icon: 'folder-kanban' },
  { id: 'task', label: 'Task Details', icon: 'check-square' },
  { id: 'team', label: 'Team Details', icon: 'users' },
  { id: 'budget', label: 'Budget Details', icon: 'wallet' },
  { id: 'reports', label: 'Reports & Analytics', icon: 'bar-chart-3' },
  { id: 'notifications', label: 'Notifications', icon: 'bell-ring' },
  { id: 'admin', label: 'Admin Modules', icon: 'shield-check' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

// ---------- Task Details ----------
// Stage flow only - checklist/dependencies/files/activity have no mock decks:
// the Task Details page renders exclusively what the API returns.
export const TSK_STAGES = ['To Do', 'In Progress', 'In Review', 'Completed'];

// ---------- Team Details ----------
// The roster is API-driven (GET /api/users/ + /api/allocations/); only the
// workload wording helper lives here.
export function workloadLabel(w) {
  return w >= 90 ? 'Overloaded' : w >= 75 ? 'Heavy' : w >= 45 ? 'Optimal' : 'Light';
}

// Currency: Indian Rupees (INR) across the whole app.
export const fmtINR = (n) => {
  const num = Number(n || 0);
  const abs = Math.abs(Math.round(num));
  return `${num < 0 ? '-' : ''}₹${abs.toLocaleString('en-IN')}`;
};
// Back-compat alias (legacy name used in a few places).
export const fmtUSD = fmtINR;

// ---------- Notifications ---------- (feed is API-driven: GET /api/notifications/)
