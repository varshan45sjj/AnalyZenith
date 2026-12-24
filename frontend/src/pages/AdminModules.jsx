import { useEffect, useMemo, useState } from 'react';
import {
  Users, ShieldCheck, Building2, BadgeCheck, ScrollText, Settings,
  Loader2, AlertTriangle, Lock, Plus, Trash2, Save, Search, X,
} from 'lucide-react';
import { useApp } from '../ui';
import { accessLevel, adminTabs, accessTone, ACCESS_MATRIX, MODULE_LABELS } from '../access';
import { getRequest, postRequest, patchRequest, deleteRequest, ApiError } from '../api';
import { useLiveSync } from '../realtime';

const TABS = [
  { id: 'user-access', label: 'User Access', icon: ShieldCheck },
  { id: 'users', label: 'Users', icon: Users },
  { id: 'roles', label: 'Roles', icon: ShieldCheck },
  { id: 'departments', label: 'Departments', icon: Building2 },
  { id: 'designations', label: 'Designations', icon: BadgeCheck },
  { id: 'audit', label: 'Audit Logs', icon: ScrollText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function AdminModules({ initialTab }) {
  const { role, user, showToast } = useApp();
  const level = accessLevel('admin', role);
  const allowedTabs = adminTabs(role);
  const [tab, setTab] = useState(initialTab && allowedTabs.includes(initialTab) ? initialTab : allowedTabs[0]);
  const [data, setData] = useState({ users: null, roles: null, departments: null, audit: null, accessUsers: null, roleDefs: null, adminRoles: null });
  const [state, setState] = useState('loading'); // loading | ready | error

  // Deep link /admin/user-access (and tab changes from the sidebar)
  useEffect(() => {
    if (initialTab && allowedTabs.includes(initialTab)) setTab(initialTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab]);

  useEffect(() => {
    if (!allowedTabs.includes(tab)) setTab(allowedTabs[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  // Endpoints the visible tabs need (shared by the initial load and the
  // silent real-time refetch below).
  const needFor = () => {
    const need = [];
    if (allowedTabs.includes('user-access')) {
      need.push(['accessUsers', '/admin/users/'], ['roleDefs', '/roles/'], ['adminRoles', '/admin/roles/']);
    }
    if (allowedTabs.includes('users')) need.push(['users', '/users/']);
    if (allowedTabs.includes('roles')) need.push(['roles', '/roles/']);
    if (allowedTabs.includes('departments')) need.push(['departments', '/departments/']);
    if (allowedTabs.includes('audit')) need.push(['audit', '/audit-logs/']);
    return need;
  };

  // Load whichever endpoints the visible tabs need
  useEffect(() => {
    let alive = true;
    const need = needFor();
    if (!need.length) { setState('ready'); return; }

    setState('loading');
    Promise.all(need.map(([, p]) => getRequest(p)))
      .then((results) => {
        if (!alive) return;
        setData((d) => {
          const next = { ...d };
          need.forEach(([key], i) => { next[key] = results[i]; });
          return next;
        });
        setState('ready');
      })
      .catch(() => { if (alive) setState('error'); });

    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  // Real-time (item 7): user / role / department changes made elsewhere are
  // merged in silently — no spinner, no tab reset.
  useLiveSync(['user', 'role', 'department'], () => {
    const need = needFor();
    if (!need.length) return;
    Promise.all(need.map(([, p]) => getRequest(p)))
      .then((results) => setData((d) => {
        const next = { ...d };
        need.forEach(([key], i) => { next[key] = results[i]; });
        return next;
      }))
      .catch(() => { /* keep the last snapshot */ });
  });

  const designations = useMemo(() => {
    const list = data.users || [];
    const map = new Map();
    list.forEach((u) => {
      const d = u.designation || 'Unassigned';
      map.set(d, (map.get(d) || 0) + 1);
    });
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [data.users]);

  const deptScoped = level !== 'Full'; // Manager / Dept Head / Employee: dept view only
  const departments = useMemo(() => {
    const list = data.departments || [];
    if (!deptScoped) return list;
    // Limited view: highlight own department
    return list;
  }, [data.departments, deptScoped]);

  return (
    <div className="space-y-5">
      {/* Header + access declaration */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#37353E]">Admin Modules</h2>
          <p className="text-xs text-[#44444E]">
            Users, roles, permissions, departments, designations, audit logs, and system settings.
          </p>
        </div>
        <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${accessTone(level)}`}>
          <ShieldCheck className="w-3.5 h-3.5" />
          {role} access: {level}
        </span>
      </div>

      {level === 'No' ? (
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-10 text-center space-y-3">
          <Lock className="w-8 h-8 mx-auto text-rose-500" />
          <p className="text-sm font-bold text-[#37353E]">No access to Admin Modules</p>
          <p className="text-xs text-[#44444E]">Your role ({role}) cannot view system administration.</p>
        </div>
      ) : (
        <>
          {/* RBAC access matrix strip — shows every module × this role */}
          <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E] mb-2.5">
              Your access levels (RBAC matrix)
            </p>
            <div className="flex flex-wrap gap-2">
              {Object.keys(MODULE_LABELS).map((m) => {
                const lv = ACCESS_MATRIX[m][role] || 'No';
                return (
                  <div
                    key={m}
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] ${accessTone(lv)}`}
                    title={`${MODULE_LABELS[m]} → ${lv}`}
                  >
                    <span className="font-bold">{MODULE_LABELS[m]}</span>
                    <span className="mx-1.5 opacity-40">·</span>
                    <span>{lv}</span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Tabs (filtered by role) */}
          <div className="flex flex-wrap gap-1.5 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-1.5">
            {TABS.map((t) => {
              const allowed = allowedTabs.includes(t.id);
              const Icon = t.icon;
              return (
                <button
                  key={t.id} type="button"
                  disabled={!allowed}
                  onClick={() => setTab(t.id)}
                  title={allowed ? t.label : `Not included in ${level} access`}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs transition-all ${
                    tab === t.id
                      ? 'bg-[#37353E] text-white font-bold'
                      : allowed
                        ? 'font-semibold text-[#44444E] hover:bg-[#D3DAD9]/40'
                        : 'text-[#37353E]/30 cursor-not-allowed'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                  {!allowed && <Lock className="w-3 h-3" />}
                </button>
              );
            })}
          </div>

          {/* Tab body */}
          <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm overflow-hidden">
            {state === 'loading' && (
              <div className="p-10 flex items-center justify-center gap-2 text-xs text-[#44444E]">
                <Loader2 className="w-4 h-4 animate-spin text-[#715A5A]" /> Loading from Django API…
              </div>
            )}
            {state === 'error' && (
              <div className="p-10 text-center space-y-2">
                <AlertTriangle className="w-6 h-6 mx-auto text-amber-500" />
                <p className="text-xs font-semibold text-[#37353E]">Cannot reach the backend at 127.0.0.1:8000</p>
                <p className="text-[11px] text-[#44444E]">Start it with <code className="bg-[#D3DAD9]/50 px-1 rounded">python manage.py runserver</code></p>
              </div>
            )}
            {state === 'ready' && (
              <div className="overflow-x-auto">
                {tab === 'user-access' && (
                  <UserAccessPanel
                    rows={data.accessUsers || []}
                    roleDefs={data.roleDefs || []}
                    adminRoles={data.adminRoles || []}
                    departments={data.departments || []}
                    meId={user?.id}
                    onRefresh={() => {
                      setState('loading');
                      Promise.all([
                        getRequest('/admin/users/'),
                        getRequest('/admin/roles/'),
                        getRequest('/audit-logs/').catch(() => []),
                      ])
                        .then(([u, r, a]) => setData((d) => ({ ...d, accessUsers: u, adminRoles: r, audit: a })))
                        .catch(() => {})
                        .finally(() => setState('ready'));
                    }}
                  />
                )}
                {tab === 'users' && <UsersTable rows={data.users || []} />}
                {tab === 'roles' && <RolesTable rows={data.roles || []} />}
                {tab === 'departments' && <DepartmentsTable rows={departments} scoped={deptScoped} user={user} />}
                {tab === 'designations' && <DesignationsTable rows={designations} />}
                {tab === 'audit' && <AuditTable rows={data.audit || []} />}
                {tab === 'settings' && <SettingsPanel />}
              </div>
            )}
          </section>

          {deptScoped && (
            <p className="text-[11px] text-[#44444E] flex items-center gap-1.5">
              <Lock className="w-3 h-3 text-amber-600" />
              Limited view — only departments are included in &ldquo;{level}&rdquo; access for {role}.
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ---- tables ---------------------------------------------------------------

function Th({ children, right }) {
  return (
    <th className={`py-2.5 px-4 text-[11px] uppercase tracking-wider ${right ? 'text-right' : 'text-left'}`}>
      {children}
    </th>
  );
}

function Empty({ cols }) {
  return (
    <tr>
      <td colSpan={cols} className="py-8 text-center text-xs text-[#44444E]">No records.</td>
    </tr>
  );
}

function UsersTable({ rows }) {
  const { showToast, navigate } = useApp();
  return (
    <table className="w-full text-left border-collapse min-w-[720px]">
      <thead className="bg-[#37353E] text-white">
        <tr><Th>Name</Th><Th>Email</Th><Th>Role</Th><Th>Department</Th><Th>Status</Th><Th right>Code</Th></tr>
      </thead>
      <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
        {rows.map((u) => (
          <tr
            key={u.id}
            onClick={() => navigate('team', u.id)}
            title={`Open ${u.full_name} in Team Details`}
            className="hover:bg-[#D3DAD9]/20 cursor-pointer"
          >
            <td className="py-3 px-4 font-bold text-[#37353E]">
              {u.full_name}
              <div className="font-normal text-[11px] text-[#44444E]">{u.designation || '—'}</div>
            </td>
            <td className="py-3 px-4 text-[#44444E]">{u.email}</td>
            <td className="py-3 px-4">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#715A5A]/15 text-[#715A5A]">
                {u.role_name}
              </span>
            </td>
            <td className="py-3 px-4 text-[#44444E]">{u.department_name || '—'}</td>
            <td className="py-3 px-4">
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${u.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                {u.is_active ? 'Active' : 'Disabled'}
              </span>
            </td>
            <td className="py-3 px-4 text-right font-mono text-[11px] text-[#44444E]">{u.employee_code}</td>
          </tr>
        ))}
        {!rows.length && <Empty cols={6} />}
      </tbody>
      <caption className="sr-only">Users</caption>
    </table>
  );
}

// ---- /admin/user-access (Admin only) --------------------------------------
// GET/POST /api/admin/users/ · PATCH/DELETE /api/admin/users/<id>/
// GET/PATCH /api/admin/roles/ — every mutation is written to accounts_auditlog.
function UserAccessPanel({ rows, roleDefs, adminRoles, departments, meId, onRefresh }) {
  const { showToast, navigate } = useApp();
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [draft, setDraft] = useState({
    full_name: '', email: '', employee_code: '', password: '',
    role: '', department: '', designation: '',
  });
  const [edits, setEdits] = useState({}); // userId -> partial payload
  const [permEdits, setPermEdits] = useState({}); // roleId -> permissions payload

  // Search + filters — client-side over the loaded roster (data-driven).
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('');     // role id
  const [deptFilter, setDeptFilter] = useState('');     // department id or 'none'
  const [statusFilter, setStatusFilter] = useState(''); // 'active' | 'disabled'

  const hasFilters = !!(query.trim() || roleFilter || deptFilter || statusFilter);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((u) => {
      if (q) {
        const hay = `${u.full_name || ''} ${u.email || ''} ${u.employee_code || ''} ${u.designation || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (roleFilter && String(u.role) !== roleFilter) return false;
      if (deptFilter === 'none') { if (u.department) return false; }
      else if (deptFilter && String(u.department ?? '') !== deptFilter) return false;
      if (statusFilter === 'active' && !u.is_active) return false;
      if (statusFilter === 'disabled' && u.is_active) return false;
      return true;
    });
  }, [rows, query, roleFilter, deptFilter, statusFilter]);

  const clearFilters = () => {
    setQuery('');
    setRoleFilter('');
    setDeptFilter('');
    setStatusFilter('');
  };

  const setField = (id, patch) => setEdits((e) => ({ ...e, [id]: { ...(e[id] || {}), ...patch } }));
  const isDirty = (id) => Object.keys(edits[id] || {}).length > 0;

  const errText = (err) =>
    err instanceof ApiError || err?.message
      ? (() => {
          const body = err?.data;
          if (body && typeof body === 'object') {
            const msgs = [];
            Object.entries(body).forEach(([k, v]) => {
              (Array.isArray(v) ? v : [v]).forEach((m) =>
                msgs.push(`${k === 'non_field_errors' || k === 'detail' ? '' : `${k}: `}${m}`));
            });
            if (msgs.length) return msgs.join(' · ');
          }
          return err.message || 'Request failed';
        })()
      : 'Request failed';

  const createUser = async (e) => {
    e.preventDefault();
    if (!draft.full_name.trim() || !draft.email.trim() || !draft.role) {
      showToast('Name, email and role are required.');
      return;
    }
    setBusyId('new');
    try {
      const created = await postRequest('/admin/users/', {
        full_name: draft.full_name.trim(),
        email: draft.email.trim(),
        employee_code: draft.employee_code.trim(), // blank → backend assigns EMP-00XX
        password: draft.password,
        role: draft.role,
        department: draft.department || null,
        designation: draft.designation.trim(),
      });
      setDraft({ full_name: '', email: '', employee_code: '', password: '', role: '', department: '', designation: '' });
      setAdding(false);
      showToast(`User created · ID ${created?.employee_code || 'assigned'} · audit-logged.`);
      onRefresh();
    } catch (err) { showToast(errText(err)); }
    finally { setBusyId(null); }
  };

  const saveRow = async (u) => {
    const payload = edits[u.id];
    if (!payload) return;
    setBusyId(u.id);
    try {
      await patchRequest(`/admin/users/${u.id}/`, payload);
      setEdits((e) => { const n = { ...e }; delete n[u.id]; return n; });
      showToast('User access updated.');
      onRefresh();
    } catch (err) { showToast(errText(err)); }
    finally { setBusyId(null); }
  };

  const removeUser = async (u) => {
    if (!window.confirm(`Delete ${u.full_name} (${u.email})? This cannot be undone.`)) return;
    setBusyId(u.id);
    try {
      await deleteRequest(`/admin/users/${u.id}/`);
      showToast('User deleted and audit-logged.');
      onRefresh();
    } catch (err) { showToast(errText(err)); }
    finally { setBusyId(null); }
  };

  const saveRolePerms = async (r) => {
    const payload = permEdits[r.id];
    if (!payload) return;
    setBusyId(`role-${r.id}`);
    try {
      await patchRequest(`/admin/roles/${r.id}/`, payload);
      setPermEdits((e) => { const n = { ...e }; delete n[r.id]; return n; });
      showToast(`${r.name} permissions updated.`);
      onRefresh();
    } catch (err) { showToast(errText(err)); }
    finally { setBusyId(null); }
  };

  const inputCls = 'rounded-lg border border-[#37353E]/15 px-2.5 py-1.5 text-[11px] text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30';

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-bold text-[#37353E]">User Access Management</p>
          <p className="text-[11px] text-[#44444E]">
            Employee ID, role, department, active state and module permissions — Admin only, every change audit-logged.
          </p>
        </div>
        <button
          type="button" onClick={() => setAdding((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[#37353E] text-white hover:bg-[#2C2A33]"
        >
          <Plus className="w-3.5 h-3.5" /> {adding ? 'Cancel' : 'Add User'}
        </button>
      </div>

      {adding && (
        <form onSubmit={createUser} className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-2 rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 p-3">
          <input placeholder="Full name *" value={draft.full_name} onChange={(e) => setDraft((d) => ({ ...d, full_name: e.target.value }))} className={inputCls} />
          <input placeholder="Email *" value={draft.email} onChange={(e) => setDraft((d) => ({ ...d, email: e.target.value }))} className={inputCls} />
          <input placeholder="Employee ID (blank = auto EMP-00XX)" value={draft.employee_code} onChange={(e) => setDraft((d) => ({ ...d, employee_code: e.target.value }))} className={inputCls} title="Leave blank to get the next ID in the sequence" />
          <input placeholder="Designation" value={draft.designation} onChange={(e) => setDraft((d) => ({ ...d, designation: e.target.value }))} className={inputCls} />
          <select value={draft.role} onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value }))} className={inputCls}>
            <option value="">Role *</option>
            {roleDefs.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <select value={draft.department} onChange={(e) => setDraft((d) => ({ ...d, department: e.target.value }))} className={inputCls}>
            <option value="">Department</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <input type="password" placeholder="Password" value={draft.password} onChange={(e) => setDraft((d) => ({ ...d, password: e.target.value }))} className={inputCls} />
          <button type="submit" disabled={busyId === 'new'} className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-[#715A5A] text-white hover:bg-[#5E4A4A] disabled:opacity-60">
            {busyId === 'new' ? 'Creating…' : 'Create user'}
          </button>
        </form>
      )}

      {/* Search + filters — find a specific user */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[210px] max-w-xs">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#44444E]/60 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, email or employee ID…"
            aria-label="Search users"
            className={`${inputCls} w-full pl-8`}
          />
        </div>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          aria-label="Filter by role"
          className={inputCls}
        >
          <option value="">All roles</option>
          {roleDefs.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          aria-label="Filter by department"
          className={inputCls}
        >
          <option value="">All departments</option>
          <option value="none">No department</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className={inputCls}
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="disabled">Disabled</option>
        </select>
        {hasFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-[#715A5A] hover:bg-[#715A5A]/10 border border-[#715A5A]/30"
          >
            <X className="w-3 h-3" /> Clear
          </button>
        )}
        <span className="text-[11px] text-[#44444E] font-semibold ml-auto">
          {filtered.length} of {rows.length} {rows.length === 1 ? 'user' : 'users'}
        </span>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[#37353E]/12">
        <table className="w-full text-left border-collapse min-w-[860px]">
          <thead className="bg-[#37353E] text-white">
            <tr>
              <Th>User</Th><Th>Employee ID</Th><Th>Role</Th><Th>Department</Th><Th>Status</Th><Th right>Actions</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
            {filtered.map((u) => {
              const patch = edits[u.id] || {};
              const roleVal = 'role' in patch ? patch.role : u.role;
              const deptVal = 'department' in patch ? patch.department : (u.department ?? '');
              const codeVal = 'employee_code' in patch ? patch.employee_code : u.employee_code;
              const activeVal = 'is_active' in patch ? patch.is_active : u.is_active;
              return (
                <tr key={u.id} className={`hover:bg-[#D3DAD9]/20 ${isDirty(u.id) ? 'bg-amber-50/40' : ''}`}>
                  <td className="py-2.5 px-4 font-bold text-[#37353E]">
                    <button
                      type="button"
                      onClick={() => navigate('team', u.id)}
                      title={`Open ${u.full_name} in Team Details`}
                      className="text-left hover:text-[#715A5A] hover:underline"
                    >
                      {u.full_name}
                    </button>
                    <div className="font-normal text-[11px] text-[#44444E]">{u.email}</div>
                  </td>
                  <td className="py-2.5 px-3">
                    <input
                      value={codeVal || ''} onChange={(e) => setField(u.id, { employee_code: e.target.value })}
                      className={`${inputCls} w-28 font-mono`} aria-label={`Employee ID for ${u.full_name}`}
                    />
                  </td>
                  <td className="py-2.5 px-3">
                    <select value={roleVal || ''} onChange={(e) => setField(u.id, { role: e.target.value })} className={inputCls}>
                      {roleDefs.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </td>
                  <td className="py-2.5 px-3">
                    <select value={deptVal} onChange={(e) => setField(u.id, { department: e.target.value || null })} className={inputCls}>
                      <option value="">—</option>
                      {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </td>
                  <td className="py-2.5 px-3">
                    <button
                      type="button"
                      onClick={() => setField(u.id, { is_active: !activeVal })}
                      title="Toggle active state"
                      className={`px-2.5 py-1 rounded-full text-[10px] font-bold border ${activeVal ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}`}
                    >
                      {activeVal ? 'Active' : 'Disabled'}
                    </button>
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    <div className="inline-flex items-center gap-1.5 justify-end">
                      <button
                        type="button" onClick={() => saveRow(u)}
                        disabled={!isDirty(u.id) || busyId === u.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-[#715A5A] text-white hover:bg-[#5E4A4A] disabled:opacity-40"
                      >
                        <Save className="w-3 h-3" /> {busyId === u.id ? 'Saving' : 'Save'}
                      </button>
                      <button
                        type="button" onClick={() => removeUser(u)}
                        disabled={u.id === meId || busyId === u.id}
                        title={u.id === meId ? 'You cannot delete your own account' : 'Delete user'}
                        className="p-1.5 rounded-lg text-[#44444E]/60 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-30 disabled:hover:text-[#44444E]/60"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!filtered.length && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-xs text-[#44444E]">
                  {rows.length
                    ? <>No users match <strong className="text-[#37353E]">{query.trim() || 'your filters'}</strong> — try different criteria.</>
                    : 'No records.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Module permissions per role — GET/PATCH /api/admin/roles/ */}
      <div className="space-y-2.5">
        <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Role module permissions</p>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {adminRoles.map((r) => {
            const current = (permEdits[r.id]?.permissions) || r.permissions || {};
            const mods = current.modules || {};
            const setModule = (m, lv) => {
              setPermEdits((e) => ({
                ...e,
                [r.id]: { permissions: { ...current, modules: { ...mods, [m]: lv } } },
              }));
            };
            const dirty = !!permEdits[r.id];
            return (
              <div key={r.id} className="rounded-xl border border-[#37353E]/12 p-3.5 bg-[#D3DAD9]/15 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-[#37353E]">
                    {r.name} <span className="font-normal text-[#44444E]">({r.user_count} users)</span>
                  </p>
                  <button
                    type="button" onClick={() => saveRolePerms(r)}
                    disabled={!dirty || busyId === `role-${r.id}`}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#37353E] text-white disabled:opacity-40"
                  >
                    {busyId === `role-${r.id}` ? 'Saving' : 'Save'}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {Object.keys(MODULE_LABELS).filter((m) => m !== 'settings').map((m) => {
                    // stored permission keys use 'admin_modules' for the Admin module
                    const key = m === 'admin' ? 'admin_modules' : m;
                    const options = [...new Set(Object.values(ACCESS_MATRIX[m] || {}).filter(Boolean))];
                    const val = mods[key] || '';
                    return (
                      <label key={m} className="flex items-center justify-between gap-2 rounded-lg bg-white border border-[#37353E]/10 px-2 py-1.5">
                        <span className="text-[10px] font-semibold text-[#44444E] truncate">{MODULE_LABELS[m]}</span>
                        <select
                          value={options.includes(val) ? val : ''}
                          onChange={(e) => setModule(key, e.target.value)}
                          className="text-[10px] font-bold text-[#37353E] bg-transparent focus:outline-none"
                        >
                          <option value="">—</option>
                          {options.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function RolesTable({ rows }) {
  return (
    <div className="p-4 space-y-3">
      {rows.map((r) => {
        const mods = r.permissions?.modules || {};
        return (
          <div key={r.id} className="rounded-xl border border-[#37353E]/12 p-3.5 bg-[#D3DAD9]/15">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-bold text-[#37353E]">{r.name}</p>
              <span className="font-mono text-[10px] text-[#44444E]">{Object.keys(mods).length} modules</span>
            </div>
            {r.description && <p className="text-[11px] text-[#44444E] mt-0.5">{r.description}</p>}
            <div className="flex flex-wrap gap-1.5 mt-2">
              {Object.entries(mods).map(([m, lv]) => (
                <span key={m} className="px-2 py-0.5 rounded bg-white border border-[#37353E]/10 text-[10px] font-semibold text-[#37353E]">
                  {MODULE_LABELS[m] || m}: <strong>{lv}</strong>
                </span>
              ))}
            </div>
          </div>
        );
      })}
      {!rows.length && <p className="text-xs text-[#44444E] p-3">No roles.</p>}
    </div>
  );
}

function DepartmentsTable({ rows, scoped, user }) {
  const { navigate } = useApp();
  return (
    <table className="w-full text-left border-collapse min-w-[560px]">
      <thead className="bg-[#37353E] text-white">
        <tr><Th>Department</Th><Th>Code</Th><Th>Head</Th><Th right>Members</Th></tr>
      </thead>
      <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
        {rows.map((d) => {
          const mine = scoped && user?.department === d.name;
          return (
            <tr key={d.id} className={`hover:bg-[#D3DAD9]/20 ${mine ? 'bg-[#715A5A]/8 ring-1 ring-inset ring-[#715A5A]/25' : ''}`}>
              <td className="py-3 px-4 font-bold text-[#37353E]">
                {d.name}
                {mine && <span className="ml-2 px-1.5 py-0.5 rounded bg-[#715A5A] text-white text-[9px] font-bold">YOUR DEPT</span>}
              </td>
              <td className="py-3 px-4 font-mono font-semibold text-[#44444E]">{d.code}</td>
              <td className="py-3 px-4 text-[#44444E]">
                {d.head_id ? (
                  <button
                    type="button"
                    onClick={() => navigate('team', d.head_id)}
                    title={`Open ${d.head_name} in Team Details`}
                    className="hover:text-[#715A5A] hover:underline font-semibold"
                  >
                    {d.head_name}
                  </button>
                ) : (d.head_name || '—')}
              </td>
              <td className="py-3 px-4 text-right font-bold text-[#37353E]">{d.member_count}</td>
            </tr>
          );
        })}
        {!rows.length && <Empty cols={4} />}
      </tbody>
    </table>
  );
}

function DesignationsTable({ rows }) {
  return (
    <table className="w-full text-left border-collapse min-w-[420px]">
      <thead className="bg-[#37353E] text-white">
        <tr><Th>Designation</Th><Th right>Employees</Th></tr>
      </thead>
      <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
        {rows.map(([name, count]) => (
          <tr key={name} className="hover:bg-[#D3DAD9]/20">
            <td className="py-3 px-4 font-bold text-[#37353E]">{name}</td>
            <td className="py-3 px-4 text-right font-bold text-[#715A5A]">{count}</td>
          </tr>
        ))}
        {!rows.length && <Empty cols={2} />}
      </tbody>
    </table>
  );
}

function AuditTable({ rows }) {
  const { navigate, setActiveProject, myProjects } = useApp();

  // target_model → in-app detail page (unknown models stay inert).
  const kindOf = (a) => {
    const m = String(a.target_model || '').toLowerCase().replace(/[.\s]/g, '_');
    if (m === 'accounts_user') return /deleted/.test(a.action || '') ? null : 'user';
    if (m === 'projects_project') return 'project';
    if (m === 'tasks_task') return 'task';
    return null;
  };
  const openTarget = (a) => {
    const kind = kindOf(a);
    if (kind === 'user') navigate('team', a.target_id);
    else if (kind === 'task') navigate('task', a.target_id);
    else if (kind === 'project') {
      if (myProjects.some((p) => p.id === a.target_id)) setActiveProject(a.target_id);
      navigate('project');
    }
  };

  return (
    <table className="w-full text-left border-collapse min-w-[680px]">
      <thead className="bg-[#37353E] text-white">
        <tr><Th>Action</Th><Th>Target</Th><Th>Actor</Th><Th>IP</Th><Th right>When</Th></tr>
      </thead>
      <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
        {rows.map((a) => {
          const kind = kindOf(a);
          return (
            <tr
              key={a.id}
              onClick={() => kind && openTarget(a)}
              title={kind ? `Open this ${kind}` : undefined}
              className={`hover:bg-[#D3DAD9]/20 ${kind ? 'cursor-pointer' : ''}`}
            >
              <td className="py-3 px-4 font-bold text-[#37353E]">{a.action}</td>
              <td className="py-3 px-4 font-mono text-[11px] text-[#44444E]">{a.target_model}:{a.target_id}</td>
              <td className="py-3 px-4 text-[#44444E]">{a.actor_name || '—'}</td>
              <td className="py-3 px-4 font-mono text-[11px] text-[#44444E]">{a.ip_address || '—'}</td>
              <td className="py-3 px-4 text-right text-[#44444E]">{a.created_at ? new Date(a.created_at).toLocaleString() : '—'}</td>
            </tr>
          );
        })}
        {!rows.length && <Empty cols={5} />}
      </tbody>
    </table>
  );
}

function SettingsPanel() {
  const settings = [
    ['Platform name', 'AnalyZenith (ProjectFlow)'],
    ['Environment', 'Development'],
    ['Auth', 'DRF Token + RBAC (5 roles)'],
    ['Database', 'MySQL · az_platform'],
    ['Backend', 'Django 4.2 + DRF · :8000'],
    ['Frontend', 'React 19 + Vite · :5173'],
    ['Audit logging', 'Enabled (accounts_auditlog)'],
  ];
  return (
    <div className="p-5 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {settings.map(([k, v]) => (
          <div key={k} className="p-3.5 rounded-xl bg-[#D3DAD9]/20 border border-[#37353E]/10">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">{k}</p>
            <p className="text-sm font-semibold text-[#37353E] mt-1">{v}</p>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-3">
        Read-only — these values describe the running stack. There is no settings
        endpoint, so nothing here can be edited or saved.
      </p>
    </div>
  );
}