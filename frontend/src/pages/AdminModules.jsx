import { useEffect, useMemo, useState } from 'react';
import {
  Users, ShieldCheck, Building2, BadgeCheck, ScrollText, Settings,
  Loader2, AlertTriangle, Lock,
} from 'lucide-react';
import { useApp } from '../ui';
import { accessLevel, adminTabs, accessTone, ACCESS_MATRIX, MODULE_LABELS } from '../access';
import { getRequest } from '../api';

const TABS = [
  { id: 'users', label: 'Users', icon: Users },
  { id: 'roles', label: 'Roles', icon: ShieldCheck },
  { id: 'departments', label: 'Departments', icon: Building2 },
  { id: 'designations', label: 'Designations', icon: BadgeCheck },
  { id: 'audit', label: 'Audit Logs', icon: ScrollText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function AdminModules() {
  const { role, user, showToast } = useApp();
  const level = accessLevel('admin', role);
  const allowedTabs = adminTabs(role);
  const [tab, setTab] = useState(allowedTabs[0]);
  const [data, setData] = useState({ users: null, roles: null, departments: null, audit: null });
  const [state, setState] = useState('loading'); // loading | ready | error

  useEffect(() => {
    if (!allowedTabs.includes(tab)) setTab(allowedTabs[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  // Load whichever endpoints the visible tabs need
  useEffect(() => {
    let alive = true;
    const need = [];
    if (allowedTabs.includes('users')) need.push(['users', '/users/']);
    if (allowedTabs.includes('roles')) need.push(['roles', '/roles/']);
    if (allowedTabs.includes('departments')) need.push(['departments', '/departments/']);
    if (allowedTabs.includes('audit')) need.push(['audit', '/audit-logs/']);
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
  const { showToast } = useApp();
  return (
    <table className="w-full text-left border-collapse min-w-[720px]">
      <thead className="bg-[#37353E] text-white">
        <tr><Th>Name</Th><Th>Email</Th><Th>Role</Th><Th>Department</Th><Th>Status</Th><Th right>Code</Th></tr>
      </thead>
      <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
        {rows.map((u) => (
          <tr key={u.id} className="hover:bg-[#D3DAD9]/20">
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
              <td className="py-3 px-4 text-[#44444E]">{d.head_name || '—'}</td>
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
  return (
    <table className="w-full text-left border-collapse min-w-[680px]">
      <thead className="bg-[#37353E] text-white">
        <tr><Th>Action</Th><Th>Target</Th><Th>Actor</Th><Th>IP</Th><Th right>When</Th></tr>
      </thead>
      <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
        {rows.map((a) => (
          <tr key={a.id} className="hover:bg-[#D3DAD9]/20">
            <td className="py-3 px-4 font-bold text-[#37353E]">{a.action}</td>
            <td className="py-3 px-4 font-mono text-[11px] text-[#44444E]">{a.target_model}:{a.target_id}</td>
            <td className="py-3 px-4 text-[#44444E]">{a.actor_name || '—'}</td>
            <td className="py-3 px-4 font-mono text-[11px] text-[#44444E]">{a.ip_address || '—'}</td>
            <td className="py-3 px-4 text-right text-[#44444E]">{a.created_at ? new Date(a.created_at).toLocaleString() : '—'}</td>
          </tr>
        ))}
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