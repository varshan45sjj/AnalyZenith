import { createContext, useContext, useRef, useState, useCallback, useEffect } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { getStoredUser, storeSession, clearSession, patchStoredUser, loginRequest, logoutRequest, meRequest, myProjectsRequest } from './api';

// =========================================================
// App-wide context: auth (user/role), navigation, toast,
// multi-project scope (Project Switcher) + workload
// =========================================================
const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

// =========================================================
// Lightweight path router (no react-router dependency).
// Deep links: /tasks/:taskId, /team/:employeeId,
// /admin/user-access, /project, /budget, /reports, ...
// =========================================================
const ROUTE_FOR = (page, id) => {
  switch (page) {
    case 'task': return id ? `/tasks/${id}` : '/tasks';
    case 'team': return id ? `/team/${id}` : '/team';
    case 'project': return '/project';
    case 'budget': return '/budget';
    case 'reports': return '/reports';
    case 'notifications': return '/notifications';
    case 'admin': return id === 'user-access' ? '/admin/user-access' : '/admin';
    case 'settings': return '/settings';
    default: return '/';
  }
};

const parsePath = (path) => {
  const clean = (path || '/').split('?')[0].replace(/\/+$/, '') || '/';
  const parts = clean.split('/').filter(Boolean);
  if (!parts.length) return { page: 'dashboard', detail: null };
  const [head, tail] = parts;
  if (head === 'tasks' || head === 'task') return { page: 'task', detail: tail || null };
  if (head === 'team') return { page: 'team', detail: tail || null };
  if (head === 'admin') return { page: 'admin', detail: tail === 'user-access' ? 'user-access' : null };
  const known = ['project', 'budget', 'reports', 'notifications', 'dashboard', 'settings'];
  return { page: known.includes(head) ? head : 'dashboard', detail: null };
};

export function AppProvider({ children }) {
  const initialRoute = typeof window !== 'undefined' ? parsePath(window.location.pathname) : { page: 'dashboard', detail: null };
  const [page, setPage] = useState(initialRoute.page);
  const [detail, setDetail] = useState(initialRoute.detail); // taskId | employeeId | 'user-access' | null
  const [toast, setToast] = useState(null);
  const timer = useRef(null);

  // ---- auth: user comes from the backend login; role = user.role ----
  const [user, setUser] = useState(() => getStoredUser());
  const [authReady, setAuthReady] = useState(!getStoredUser());
  const role = user?.role || null;

  // ---- multi-project scope: /api/my-projects/ per RBAC role ----
  const [myProjects, setMyProjects] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState('all'); // 'all' | project uuid
  const [workload, setWorkload] = useState({ total: 0, warning: false });

  // ---- Create New Project wizard (Admin & Manager only) ----
  const [projectWizardOpen, setProjectWizardOpen] = useState(false);
  const openProjectWizard = useCallback(() => setProjectWizardOpen(true), []);
  const closeProjectWizard = useCallback(() => setProjectWizardOpen(false), []);

  const refreshProjects = useCallback(() => {
    if (!getStoredUser()) {
      setMyProjects([]);
      setActiveProjectId('all');
      setWorkload({ total: 0, warning: false });
      return Promise.resolve();
    }
    return myProjectsRequest()
      .then((data) => {
        const list = data.projects || [];
        setMyProjects(list);
        setWorkload({ total: data.total_workload_pct ?? 0, warning: !!data.workload_warning });
        setActiveProjectId((current) =>
          current === 'all' || list.some((p) => p.id === current) ? current : 'all'
        );
      })
      .catch(() => { /* server unreachable — keep last scope */ });
  }, []);

  // Restore/validate the stored session once on boot.
  useEffect(() => {
    if (!getStoredUser()) return;
    let alive = true;
    meRequest()
      .then((me) => { if (alive) setUser(me); })
      .catch(() => { if (alive) { clearSession(); setUser(null); } })
      .finally(() => { if (alive) setAuthReady(true); });
    return () => { alive = false; };
  }, []);

  // Load (or clear) the project scope whenever the signed-in user changes.
  useEffect(() => { refreshProjects(); }, [user, refreshProjects]);

  const setActiveProject = useCallback((id) => {
    setActiveProjectId(id || 'all');
  }, []);

  const login = useCallback(async (email, password) => {
    const data = await loginRequest(email, password); // {token, user}
    storeSession(data.token, data.user);
    setUser(data.user);
    setPage('dashboard');
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try { await logoutRequest(); } catch { /* token may already be invalid */ }
    clearSession();
    setUser(null);
    setPage('dashboard');
  }, []);

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 2400);
  }, []);

  // Merge fields into the signed-in user (avatar_url, availability, …) —
  // used by Settings so the top bar/sidebar refresh without a reload.
  const updateUser = useCallback((patch) => {
    const next = patchStoredUser(patch);
    if (next) setUser(next);
    else setUser((u) => (u ? { ...u, ...patch } : u));
  }, []);

  // navigate('task') · navigate('team', employeeId) ·
  // navigate({ page: 'admin', id: 'user-access' }) · navigate('/budget')
  const navigate = useCallback((target, id) => {
    let p; let d;
    if (target && typeof target === 'object') {
      p = target.page; d = target.id ?? null;
    } else if (typeof target === 'string' && target.startsWith('/')) {
      const parsed = parsePath(target);
      p = parsed.page; d = parsed.detail;
    } else {
      p = target; d = id ?? null;
    }
    if (!p) return;
    setPage(p);
    setDetail(d);
    const path = ROUTE_FOR(p, d);
    if (window.location.pathname !== path) {
      try { window.history.pushState({ page: p, detail: d }, '', path); } catch { /* file:// etc. */ }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Browser back / forward
  useEffect(() => {
    const onPop = () => {
      const r = parsePath(window.location.pathname);
      setPage(r.page);
      setDetail(r.detail);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const activeProject = myProjects.find((p) => p.id === activeProjectId) || null;

  return (
    <AppCtx.Provider
      value={{
        page, setPage, detail, navigate, role, user, login, logout, authReady, showToast,
        updateUser,
        myProjects, activeProjectId, setActiveProject, activeProject,
        workload, refreshProjects,
        projectWizardOpen, openProjectWizard, closeProjectWizard,
      }}
    >
      {children}
      <Toast msg={toast} />
    </AppCtx.Provider>
  );
}

function Toast({ msg }) {
  const visible = msg != null;
  return (
    <div
      className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-2 bg-[#37353E] text-white text-xs font-semibold px-4 py-2.5 rounded-xl shadow-lg transition-all duration-200 ${
        visible ? 'opacity-100 translate-y-0' : 'opacity-0 pointer-events-none translate-y-2'
      }`}
    >
      <CheckCircle2 className="w-4 h-4 text-[#D3DAD9] shrink-0" />
      <span>{msg || 'Updated'}</span>
    </div>
  );
}

// =========================================================
// Small shared building blocks
// =========================================================

export function Ring({ pct, size = 96, color = '#715A5A', label }) {
  const r = 15.5;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg className="w-full h-full -rotate-90" viewBox="0 0 36 36">
        <circle cx="18" cy="18" r={r} fill="none" stroke="#D3DAD9" strokeWidth="3.2" />
        <circle
          cx="18" cy="18" r={r} fill="none"
          stroke={color} strokeWidth="3.2" strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.max(0, Math.min(100, pct)) / 100)}
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="text-base font-bold text-[#37353E]">{label ?? `${Math.round(pct)}%`}</span>
      </div>
    </div>
  );
}

export function ProgressBar({ pct, color = '#715A5A', h = 'h-2' }) {
  return (
    <div className={`w-full ${h} bg-[#D3DAD9] rounded-full overflow-hidden`}>
      <div
        className="h-full rounded-full transition-all duration-500"
        style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color }}
      />
    </div>
  );
}

export function copyText(text, msg, showToast) {
  if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
  showToast?.(msg || 'Copied to clipboard');
}
