import { useEffect, useRef, useState } from 'react';
import {
  Menu, Bell, ChevronDown, ShieldUser, SlidersHorizontal, LogOut,
  FolderKanban, CheckSquare, Users, Wallet, BarChart3, BellRing, LayoutDashboard,
  X, ShieldCheck, Lock, Check, Settings as SettingsIcon,
} from 'lucide-react';
import { useApp } from './ui';
import { PAGE_TITLES, NAV_ITEMS, fmtINR, GLOBAL_PAGES } from './data';
import { accessLevel, hasAccess } from './access';
import { getRequest, postRequest, ApiError } from './api';
import Avatar from './Avatar';

const ICONS = {
  'layout-dashboard': LayoutDashboard,
  'folder-kanban': FolderKanban,
  'check-square': CheckSquare,
  users: Users,
  wallet: Wallet,
  'bar-chart-3': BarChart3,
  'bell-ring': BellRing,
  'shield-check': ShieldCheck,
  settings: SettingsIcon,
};

// =========================================================
// Sticky top application bar (#37353E)
// =========================================================
export function TopBar({ onToggleSidebar, unread }) {
  const { page, navigate, role, user, logout, showToast } = useApp();
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef(null);

  useEffect(() => {
    const close = (e) => {
      if (profileRef.current && !profileRef.current.contains(e.target)) setProfileOpen(false);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);

  const doLogout = async () => {
    setProfileOpen(false);
    await logout();
    showToast('Signed out');
  };

  return (
    <header className="fixed top-0 inset-x-0 z-40 h-14 bg-[#37353E] text-white border-b border-white/10 shadow-sm">
      <div className="h-full px-3 sm:px-5 flex items-center justify-between gap-3">
        {/* Left: hamburger + logo + page title */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button" aria-label="Toggle navigation sidebar" onClick={onToggleSidebar}
            className="p-2 rounded-lg text-white/80 hover:text-white hover:bg-[#44444E] transition-colors"
          >
            <Menu className="w-5 h-5" />
          </button>
          <button type="button" onClick={() => navigate('dashboard')} className="flex items-center gap-2.5 shrink-0 focus:outline-none">
            <span className="w-8 h-8 rounded-lg bg-[#715A5A] text-white font-bold text-sm flex items-center justify-center shadow-sm tracking-tight">
              AZ
            </span>
            <span className="hidden sm:inline text-sm font-bold tracking-tight text-white">AnalyZenith</span>
          </button>
          {/* Project Scope switcher — project-facing pages only; global pages
              (Dashboard / Admin / Settings / Notifications) stay clean */}
          {!GLOBAL_PAGES.includes(page) && (
            <div className="hidden md:block ml-2">
              <ProjectSwitcher />
            </div>
          )}
        </div>

        {/* Right: role badge + bell + profile */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {/* Current role (from login) + this module's access level */}
          <div
            title={`Signed in as ${role} — access to ${PAGE_TITLES[page]}: ${accessLevel(page, role)}`}
            className="hidden sm:flex items-center gap-2 bg-[#44444E] border border-white/10 rounded-lg pl-2.5 pr-2 py-1.5"
          >
            <ShieldUser className="w-3.5 h-3.5 text-[#D3DAD9]" />
            <span className="text-xs font-semibold text-white">{role}</span>
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#715A5A] text-white">
              {accessLevel(page, role)}
            </span>
          </div>

          <button
            type="button" title="Open Notifications Center" onClick={() => navigate('notifications')}
            className="relative p-2 rounded-lg text-white/80 hover:text-white hover:bg-[#44444E] transition-colors"
          >
            <Bell className="w-4 h-4" />
            {unread > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#715A5A] text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-[#37353E]">
                {unread}
              </span>
            )}
          </button>

          <div className="relative" ref={profileRef}>
            <button
              type="button" onClick={(e) => { e.stopPropagation(); setProfileOpen((v) => !v); }}
              className="flex items-center gap-2 p-1 pr-2 rounded-full bg-[#44444E] hover:bg-[#4f4f5b] border border-white/10 transition-colors"
            >
              <Avatar user={user} size={28} bg="#715A5A" title={user?.full_name} />
              <span className="hidden md:inline text-xs font-medium text-white/90">{user?.full_name}</span>
              <ChevronDown className="w-3 h-3 text-white/60 hidden md:inline" />
            </button>

            {profileOpen && (
              <div className="absolute right-0 mt-2 w-56 bg-white rounded-xl border border-[#37353E]/15 shadow-lg py-1.5 text-xs text-[#37353E] z-50">
                <div className="px-3.5 py-2 border-b border-[#D3DAD9]/70">
                  <p className="font-bold text-[#37353E]">{user?.full_name}</p>
                  <p className="text-[11px] text-[#44444E] truncate">{user?.email}</p>
                  <div className="flex items-center gap-1.5 mt-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-[#37353E] text-white text-[10px] font-bold">{role}</span>
                    {user?.department && (
                      <span className="px-1.5 py-0.5 rounded bg-[#D3DAD9]/60 text-[#37353E] text-[10px] font-bold">
                        {user.department}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => { navigate('notifications'); setProfileOpen(false); }}
                  className="w-full text-left px-3.5 py-2 hover:bg-[#D3DAD9]/35 flex items-center gap-2"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#715A5A]" />
                  <span>Notification Preferences</span>
                </button>
                <div className="my-1 border-t border-[#D3DAD9]/70" />
                <button
                  type="button" onClick={doLogout}
                  className="w-full text-left px-3.5 py-2 hover:bg-rose-50 text-rose-700 font-medium flex items-center gap-2"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

// =========================================================
// Collapsible left sidebar (#37353E) — RBAC-gated modules
// =========================================================
// Live-status dot colours for the signed-in user (item 6).
const AVAIL_DOT = {
  Available: 'bg-emerald-500',
  Busy: 'bg-amber-500',
  'On Leave': 'bg-rose-500',
  'In Meeting': 'bg-violet-500',
};

export function Sidebar({ open, collapsed, onClose, unread }) {
  const { page, navigate, role, user, myProjects, activeProject, activeProjectId, workload } = useApp();
  const status = user?.availability || 'Available';
  return (
    <>
      {open && (
        <div onClick={onClose} className="fixed inset-0 z-30 bg-[#37353E]/50 backdrop-blur-xs lg:hidden" />
      )}
      <aside
        className={`fixed top-14 left-0 bottom-0 z-30 w-60 bg-[#37353E] text-white/85 border-r border-white/10 flex flex-col justify-between transition-transform duration-200 ${
          open ? 'translate-x-0' : '-translate-x-full'
        } ${collapsed ? 'lg:-translate-x-full' : 'lg:translate-x-0'}`}
      >
        <div className="p-3 space-y-1 overflow-y-auto">
          <p className="px-3 pt-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-white/40">
            Workspace Modules · {role}
          </p>
          {NAV_ITEMS.map((item) => {
            const Icon = ICONS[item.icon];
            const active = page === item.id;
            const level = accessLevel(item.id, role);
            const allowed = hasAccess(item.id, role);
            if (!allowed) {
              // Locked module — visible but disabled, so the RBAC matrix is explicit
              return (
                <div
                  key={item.id}
                  title={`${item.label}: no access for ${role}`}
                  className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold text-white/30 cursor-not-allowed select-none"
                >
                  <span className="flex items-center gap-3">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  <Lock className="w-3.5 h-3.5" />
                </div>
              );
            }
            return (
              <button
                key={item.id} type="button"
                onClick={() => { navigate(item.id); onClose(); }}
                title={`${item.label} — access: ${level}`}
                className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-xs transition-all ${
                  active
                    ? 'bg-[#715A5A] text-white font-bold shadow-sm'
                    : 'font-semibold text-white/75 hover:text-white hover:bg-[#44444E]'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === 'notifications' && unread > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#715A5A] text-white">
                    {unread}
                  </span>
                ) : (
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${active ? 'bg-white/15 text-white' : 'bg-white/5 text-white/45'}`}>
                    {level}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Footer: signed-in user (item 6) + active project context */}
        <div className="p-3 border-t border-white/10 space-y-2.5">
          <div className="flex items-center gap-2.5 px-1">
            <Avatar user={user} size={30} bg="#715A5A" title={`${user?.full_name || ''} · ${status}`} />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-white truncate">{user?.full_name || '—'}</p>
              <p className="text-[10px] text-white/50 truncate">
                {role}{user?.designation ? ` · ${user.designation}` : ''}
              </p>
            </div>
            <span
              title={`Live status: ${status}`}
              className={`w-2 h-2 rounded-full shrink-0 ${AVAIL_DOT[status] || 'bg-slate-400'}`}
            />
          </div>
          <button
            type="button"
            onClick={() => activeProject && navigate('project')}
            disabled={!activeProject}
            title={activeProject ? `Open ${activeProject.project_code} in Project Details` : 'No project selected'}
            className={`w-full p-3 rounded-xl bg-[#44444E] space-y-1.5 text-left transition-colors ${activeProject ? 'hover:bg-[#4E4C57] cursor-pointer' : 'cursor-default'}`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-white/55">Active Project</span>
              <span className="text-[10px] font-mono font-bold text-[#D3DAD9] truncate">
                {activeProject ? activeProject.project_code : activeProjectId === 'all' ? `${myProjects.length} in scope` : '—'}
              </span>
            </div>
            <p className="text-xs font-semibold text-white truncate">
              {activeProject ? activeProject.name : activeProjectId === 'all' ? 'All Projects' : 'No project selected'}
            </p>
            <div className="w-full h-1.5 bg-[#37353E] rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${workload.warning ? 'bg-amber-400' : 'bg-[#715A5A]'}`}
                style={{ width: `${Math.min(100, workload.total)}%` }}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-white/55">My workload</span>
              <span className={`text-[10px] font-bold ${workload.warning ? 'text-amber-400' : 'text-[#D3DAD9]'}`}>
                {workload.total}%{workload.warning ? ' ⚠' : ''}
              </span>
            </div>
          </button>
        </div>
      </aside>
    </>
  );
}

// =========================================================
// Project Switcher — multi-project scope (RBAC) on every module
// =========================================================
export function ProjectSwitcher() {
  const { myProjects, activeProjectId, setActiveProject, activeProject, workload, showToast } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  if (!myProjects.length) return null;

  const pick = (id, label) => {
    setActiveProject(id);
    setOpen(false);
    showToast(`Project scope: ${label}`);
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Switch the active project scope"
        className="inline-flex items-center gap-2 max-w-[260px] px-3 py-1.5 rounded-xl border border-white/15 bg-[#44444E] text-xs font-bold text-white hover:border-[#715A5A] hover:bg-[#4f4f5b] shadow-xs transition-all"
      >
        <FolderKanban className="w-3.5 h-3.5 text-[#D3DAD9] shrink-0" />
        <span className="font-mono shrink-0">{activeProject ? activeProject.project_code : 'All Projects'}</span>
        <span className="hidden sm:inline text-white/70 font-semibold truncate">
          {activeProject ? activeProject.name : `${myProjects.length} in scope`}
        </span>
        <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute left-0 sm:left-auto right-0 top-full mt-2 z-50 w-80 bg-white rounded-xl border border-[#37353E]/15 shadow-xl overflow-hidden">
          <div className="px-3.5 py-2.5 bg-[#37353E] text-white flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider">Project Scope</span>
            <span
              className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                workload.warning ? 'bg-amber-400 text-[#37353E]' : 'bg-white/15 text-white/80'
              }`}
              title="Combined workload across all your projects"
            >
              Workload {workload.total}%
            </span>
          </div>

          <div className="p-1.5 max-h-72 overflow-y-auto">
            <button
              type="button"
              onClick={() => pick('all', 'All Projects')}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-all ${
                activeProjectId === 'all' ? 'bg-[#715A5A]/12 font-bold text-[#37353E]' : 'hover:bg-[#D3DAD9]/35 text-[#44444E] font-semibold'
              }`}
            >
              <span className="text-xs">All Projects ({myProjects.length})</span>
              {activeProjectId === 'all' && <Check className="w-3.5 h-3.5 text-[#715A5A]" />}
            </button>

            {myProjects.map((p) => {
              const selected = activeProjectId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => pick(p.id, p.project_code)}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left transition-all ${
                    selected ? 'bg-[#715A5A]/12 font-bold' : 'hover:bg-[#D3DAD9]/35'
                  }`}
                >
                  <span className="font-mono text-[10px] font-bold bg-[#37353E] text-white px-1.5 py-0.5 rounded shrink-0">
                    {p.project_code}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-xs truncate ${selected ? 'text-[#37353E]' : 'text-[#44444E] font-semibold'}`}>
                      {p.name}
                    </span>
                    <span className="block text-[10px] text-[#44444E]/70">{p.my_role} · {p.status}</span>
                  </span>
                  {p.my_workload_pct > 0 && (
                    <span className={`text-[10px] font-bold shrink-0 ${p.my_workload_pct > 100 ? 'text-rose-600' : 'text-[#715A5A]'}`}>
                      {p.my_workload_pct}%
                    </span>
                  )}
                  {selected && <Check className="w-3.5 h-3.5 text-[#715A5A] shrink-0" />}
                </button>
              );
            })}
          </div>

          {workload.warning && (
            <div className="px-3.5 py-2 bg-amber-50 border-t border-amber-200 text-[11px] font-semibold text-amber-800">
              Over-allocated: {workload.total}% combined workload across projects (limit 100%).
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// =========================================================
// Modals: budget expense/request + notification prefs
// =========================================================
export function Modals({ budgetModal, onCloseBudget, prefsOpen, onClosePrefs }) {
  const { showToast } = useApp();
  const mode = budgetModal?.mode || null;        // 'expense' | 'request' | null
  const presetBudget = budgetModal?.budgetId || '';

  const BLANK = { description: '', category: 'Payroll', budget: '', department: '', amount: '' };
  const [form, setForm] = useState(BLANK);
  const [budgets, setBudgets] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Load the real budgets + departments whenever a finance modal opens.
  useEffect(() => {
    if (!mode) return;
    let alive = true;
    setForm(BLANK);
    setError('');
    Promise.all([getRequest('/budgets/'), getRequest('/departments/')])
      .then(([b, d]) => {
        if (!alive) return;
        const bs = Array.isArray(b) ? b : b.results || [];
        setBudgets(bs);
        setDepartments(Array.isArray(d) ? d : d.results || []);
        setForm((f) => ({ ...f, budget: presetBudget || bs[0]?.id || '' }));
      })
      .catch(() => { if (alive) { setBudgets([]); setDepartments([]); } });
    return () => { alive = false; };
  }, [mode, presetBudget]);

  const submit = async (e) => {
    e.preventDefault();
    const amount = Number(form.amount);
    if (!form.budget || !form.department || !amount || !form.description.trim()) return;
    setSaving(true);
    setError('');
    try {
      if (mode === 'expense') {
        await postRequest('/expenses/', {
          budget: form.budget,
          department: form.department,
          category: form.category,
          amount: amount.toFixed(2),
          description: form.description.trim(),
          incurred_date: new Date().toISOString().slice(0, 10),
        });
        showToast(`Logged ${fmtINR(amount)} under ${form.category}`);
      } else {
        await postRequest('/extra-funds/', {
          budget: form.budget,
          department: form.department,
          requested_amount: amount.toFixed(2),
          justification: form.description.trim(),
        });
        showToast(`Submitted request for ${fmtINR(amount)}`);
      }
      // Let BudgetDetails re-fetch the rows we just changed.
      window.dispatchEvent(new Event('az-budget-changed'));
      setForm(BLANK);
      onCloseBudget();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save — is the server running?');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {mode && (
        <div className="fixed inset-0 z-50 bg-[#37353E]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[#37353E]/15 shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 bg-[#44444E] text-white flex items-center justify-between">
              <h3 className="text-sm font-bold">{mode === 'expense' ? 'Log Project Expense' : 'Request Extra Funds'}</h3>
              <button type="button" onClick={onCloseBudget} className="p-1 rounded-lg hover:bg-white/10">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submit} className="p-5 space-y-3.5 text-xs">
              {!budgets.length && (
                <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                  No budget in your scope yet — create a project with a baseline budget first.
                </p>
              )}
              <div>
                <label className="block font-semibold text-[#37353E] mb-1">
                  {mode === 'expense' ? 'Description' : 'Justification'}
                </label>
                <input
                  type="text" required
                  placeholder={mode === 'expense' ? 'e.g., Azure App Service Scaling' : 'e.g., Additional QA licences'}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full rounded-xl border border-[#37353E]/15 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#37353E] mb-1">Project budget</label>
                <select
                  required value={form.budget}
                  onChange={(e) => setForm({ ...form, budget: e.target.value })}
                  className="w-full rounded-xl border border-[#37353E]/15 px-3 py-2 bg-white"
                >
                  <option value="">Select a project…</option>
                  {budgets.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.project_code} — {b.project_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {mode === 'expense' && (
                  <div>
                    <label className="block font-semibold text-[#37353E] mb-1">Category</label>
                    <select
                      value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}
                      className="w-full rounded-xl border border-[#37353E]/15 px-3 py-2 bg-white"
                    >
                      <option>Payroll</option><option>Infrastructure</option>
                      <option>Software License</option><option>Other</option>
                    </select>
                  </div>
                )}
                <div className={mode === 'request' ? 'col-span-2' : ''}>
                  <label className="block font-semibold text-[#37353E] mb-1">Department</label>
                  <select
                    required value={form.department}
                    onChange={(e) => setForm({ ...form, department: e.target.value })}
                    className="w-full rounded-xl border border-[#37353E]/15 px-3 py-2 bg-white"
                  >
                    <option value="">Select a department…</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-[#37353E] mb-1">Amount (₹ INR)</label>
                <input
                  type="number" min="1" step="1" required placeholder="5000" value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  className="w-full rounded-xl border border-[#37353E]/15 px-3 py-2"
                />
              </div>
              {error && (
                <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                  {error}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={onCloseBudget} className="px-3.5 py-2 rounded-xl font-semibold text-[#44444E] hover:bg-[#D3DAD9]/40">
                  Cancel
                </button>
                <button
                  type="submit" disabled={saving || !budgets.length}
                  className="px-4 py-2 rounded-xl font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-60"
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {prefsOpen && (
        <div className="fixed inset-0 z-50 bg-[#37353E]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[#37353E]/15 shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 bg-[#44444E] text-white flex items-center justify-between">
              <h3 className="text-sm font-bold">Notification Preferences</h3>
              <button type="button" onClick={onClosePrefs} className="p-1 rounded-lg hover:bg-white/10">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              {[
                ['In-App Real-Time Alerts', true],
                ['Daily Email Digest (8:30 AM)', true],
                ['Quiet Hours (7:00 PM – 8:00 AM)', false],
              ].map(([label, def]) => (
                <label key={label} className="flex items-center justify-between p-3 rounded-xl bg-[#D3DAD9]/25 cursor-pointer">
                  <span className="font-semibold text-[#37353E]">{label}</span>
                  <input type="checkbox" defaultChecked={def} className="h-4 w-4 accent-[#715A5A]" />
                </label>
              ))}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={onClosePrefs} className="px-3.5 py-2 rounded-xl font-semibold text-[#44444E] hover:bg-[#D3DAD9]/40">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => { onClosePrefs(); showToast('Notification preferences saved'); }}
                  className="px-4 py-2 rounded-xl font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white"
                >
                  Save Preferences
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
