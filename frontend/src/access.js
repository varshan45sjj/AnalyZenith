// =========================================================
// RBAC access matrix — mirrors AnalyZenith V2 spec §Roles
// (module × role → access level). Same data is stored on
// each Role.permissions in the backend.
// =========================================================

export const ROLE_ORDER = ['Admin', 'Manager', 'Department Head', 'Team Lead', 'Employee', 'Client'];

export const ACCESS_MATRIX = {
  dashboard: {
    Admin: 'System-wide', Manager: 'Overall', 'Department Head': 'Department',
    Employee: 'Personal', Client: 'Project',
  },
  project: {
    Admin: 'All', Manager: 'Edit', 'Department Head': 'View / Manage Dept',
    Employee: 'View', Client: 'View',
  },
  task: {
    Admin: 'Oversight', Manager: 'Manage', 'Department Head': 'Assign / Review', 'Team Lead': 'Assign / Review',
    Employee: 'Update', Client: 'View',
  },
  team: {
    Admin: 'All', Manager: 'Manage', 'Department Head': 'Manage Dept Team', 'Team Lead': 'Manage Dept Team',
    Employee: 'View', Client: 'No',
  },
  budget: {
    Admin: 'Oversight', Manager: 'Manage', 'Department Head': 'Dept View / Request',
    Employee: 'No', Client: 'Summary',
  },
  reports: {
    Admin: 'System-wide', Manager: 'Project Reports', 'Department Head': 'Dept Reports',
    Employee: 'Personal Reports', Client: 'Client Reports',
  },
  notifications: {
    Admin: 'System', Manager: 'Project', 'Department Head': 'Department',
    Employee: 'Personal', Client: 'Personal',
  },
  admin: {
    Admin: 'Full', Manager: 'View Depts only', 'Department Head': 'Limited Dept View',
    Employee: 'View Depts only', Client: 'No',
  },
  // Personal settings — every role manages their own account (password etc.).
  settings: {
    Admin: 'Own Account', Manager: 'Own Account', 'Department Head': 'Own Account',
    'Team Lead': 'Own Account', Employee: 'Own Account', Client: 'Own Account',
  },
};

export const MODULE_LABELS = {
  dashboard: 'Dashboard',
  project: 'Project Details',
  task: 'Task Details',
  team: 'Team Details',
  budget: 'Budget Details',
  reports: 'Reports & Analytics',
  notifications: 'Notifications',
  admin: 'Admin Modules',
  settings: 'Settings',
};

/** Access level of `module` for `role` ('No' when the role cannot open it). */
export function accessLevel(module, role) {
  return ACCESS_MATRIX[module]?.[role] ?? 'No';
}

/** True when the role may open the module at all. */
export function hasAccess(module, role) {
  return accessLevel(module, role) !== 'No';
}

// ---- fine-grained action gates -------------------------------------------

/** Project status / milestone edits — 'All' or 'Edit'. */
export const canEditProject = (role) => ['All', 'Edit'].includes(accessLevel('project', role));

/** Create New Project wizard — Admin & Manager only (backend enforces 403). */
export const canCreateProject = (role) => ['Admin', 'Manager'].includes(role);

/** Assign/create work — Admin, Manager, Department Head (backend enforces 403). */
export const canAssignTask = (role) => ['Admin', 'Manager', 'Department Head', 'Team Lead'].includes(role);

/** Department assignment on Project Details — also open to 'View / Manage Dept'. */
export const canManageProjectDept = (role) =>
  ['All', 'Edit', 'View / Manage Dept'].includes(accessLevel('project', role)) || role === 'Team Lead';

/** Task stage / checklist / comments — anything except read-only 'View'. */
export const canUpdateTask = (role) => !['View', 'No'].includes(accessLevel('task', role));

/** Task due-date changes — Admin, Manager, Department Head (backend enforces 403). */
export const canChangeTaskDueDate = (role) => ['Admin', 'Manager', 'Department Head', 'Team Lead'].includes(role);

/** Project due-date changes — Admin & Manager only (backend enforces 403). */
export const canChangeProjectDueDate = (role) => ['Admin', 'Manager'].includes(role);

/** Completion report submission — internal roles only (Client is always 403). */
export const canCompleteTask = (role) =>
  ['Admin', 'Manager', 'Department Head', 'Team Lead', 'Employee'].includes(role);

/** Team availability + roster management. */
export const canManageTeam = (role) =>
  ['All', 'Manage', 'Manage Dept Team'].includes(accessLevel('team', role));

/** Budget sub-actions. */
export const canLogExpense = (role) => ['Oversight', 'Manage'].includes(accessLevel('budget', role));
export const canRequestFunds = (role) =>
  ['Oversight', 'Manage', 'Dept View / Request'].includes(accessLevel('budget', role)) || role === 'Team Lead';
export const canApproveFunds = (role) => ['Oversight', 'Manage'].includes(accessLevel('budget', role));

/** Admin Modules tab visibility. Client = 'No' (page blocked upstream). */
export function adminTabs(role) {
  const level = accessLevel('admin', role);
  if (level === 'Full') return ['user-access', 'users', 'roles', 'departments', 'designations', 'audit', 'settings'];
  // 'View Depts only' / 'Limited Dept View'
  return ['departments'];
}

/** Tone for the "Access: …" chip shown across the app. */
export function accessTone(level) {
  if (level === 'No') return 'bg-rose-50 text-rose-700 border-rose-200';
  if (level.startsWith('View') || level === 'Summary' || level === 'Limited Dept View')
    return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-emerald-50 text-emerald-700 border-emerald-200';
}
