import { useEffect, useMemo, useState } from 'react';
import { AppProvider, useApp } from './ui';
import { TopBar, Sidebar, Modals } from './chrome';
import { hasAccess, accessLevel, MODULE_LABELS } from './access';
import { GLOBAL_PAGES } from './data';
import { getRequest } from './api';
import { fetchNotifications, markNotifRead, markAllNotifsRead } from './notifications';
import { useLiveSync } from './realtime';

import Login from './pages/Login';
import { RealtimeSyncProvider } from './realtime';
import Dashboard from './pages/Dashboard';
import ProjectDetails from './pages/ProjectDetails';
import TaskDetails from './pages/TaskDetails';
import TeamDetails from './pages/TeamDetails';
import BudgetDetails from './pages/BudgetDetails';
import Reports from './pages/Reports';
import Notifications from './pages/Notifications';
import AdminModules from './pages/AdminModules';
import Settings from './pages/Settings';
import ProjectWizard from './wizard';

// =========================================================
// Path breadcrumbs inside the access ribbon:
// Dashboard / <Module> / <Project when scoped> / <entity>
// Every parent segment navigates back to that level; the last
// segment is the current page (plain text).
// =========================================================
function PathCrumbs() {
  const { page, detail, navigate, activeProject } = useApp();
  // Entity label for detail routes (task code / member name):
  // undefined = loading ('…'), null = fetch failed / none -> level dropped.
  const [entity, setEntity] = useState(undefined);

  useEffect(() => {
    let alive = true;
    if (page === 'task' && detail) {
      setEntity(undefined);
      getRequest(`/tasks/${detail}/`)
        .then((t) => { if (alive) setEntity(t.task_code || null); })
        .catch(() => { if (alive) setEntity(null); });
      return () => { alive = false; };
    }
    if (page === 'team' && detail) {
      setEntity(undefined);
      getRequest(`/users/${detail}/`)
        .then((u) => { if (alive) setEntity(u.full_name || null); })
        .catch(() => { if (alive) setEntity(null); });
      return () => { alive = false; };
    }
    setEntity(null);
    return undefined;
  }, [page, detail]);

  const crumbs = [{ label: 'Dashboard', go: () => navigate('dashboard') }];
  if (page !== 'dashboard') {
    crumbs.push({ label: MODULE_LABELS[page] || page, go: () => navigate(page) });
  }
  const isGlobal = GLOBAL_PAGES.includes(page);

  if (page === 'project' && activeProject) {
    crumbs.push({ label: activeProject.name }); // current level = the scoped project
  } else {
    if (activeProject && !isGlobal) {
      crumbs.push({ label: activeProject.name, go: () => navigate('project') });
    }
    if (page === 'admin' && detail === 'user-access') {
      crumbs.push({ label: 'User Access' });
    } else if ((page === 'task' || page === 'team') && detail) {
      if (entity === undefined) crumbs.push({ label: '…' });
      else if (entity) crumbs.push({ label: entity });
    }
  }

  return (
    <>
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        return (
          <span key={`${c.label}-${i}`} className="flex items-center gap-1.5 min-w-0">
            {i > 0 && <span aria-hidden="true" className="text-[#37353E]/30">/</span>}
            {last ? (
              <span className="font-semibold text-[#44444E] truncate max-w-[10rem] sm:max-w-[16rem]" title={c.label}>
                {c.label}
              </span>
            ) : (
              <button
                type="button"
                onClick={c.go}
                title={`Go to ${c.label}`}
                className="font-medium text-[#44444E]/70 hover:text-[#715A5A] hover:underline truncate max-w-[8rem] sm:max-w-[13rem]"
              >
                {c.label}
              </button>
            )}
          </span>
        );
      })}
    </>
  );
}

function Workspace() {
  const { page, detail, navigate, role, user, showToast, workload } = useApp();

  // Sidebar (mobile drawer open / desktop collapsed)
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Modals
  const [budgetModal, setBudgetModal] = useState(null); // 'expense' | 'request' | null
  const [prefsOpen, setPrefsOpen] = useState(false);

  // Notification Center feed — GET /api/notifications/?mine=true (polls every 30s)
  const [notifs, setNotifs] = useState([]);
  const unread = notifs.filter((n) => !n.read).length;

  const loadNotifs = () =>
    fetchNotifications()
      .then(setNotifs)
      .catch(() => { /* server unreachable — keep last feed */ });

  // Real-time: a new notification (or any polling tick while the WS is
  // down) silently refreshes the feed — no reload, no lost focus.
  useLiveSync(['notification'], loadNotifs);

  useEffect(() => {
    if (!user) { setNotifs([]); return; }
    loadNotifs();
    // Silent background refresh every 60s - paused while the tab is hidden.
    const tick = () => { if (!document.hidden) loadNotifs(); };
    const iv = setInterval(tick, 60000);
    const onVis = () => { if (!document.hidden) loadNotifs(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // RBAC guard: bounce to dashboard when the role cannot open the current page
  useEffect(() => {
    if (role && page && !hasAccess(page, role)) {
      showToast(`No access: ${role} cannot open ${MODULE_LABELS[page] || page}`);
      navigate('dashboard');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, page]);

  const toggleRead = (id) => {
    const current = notifs.find((n) => n.id === id);
    const next = !current?.read;
    setNotifs((s) => s.map((n) => (n.id === id ? { ...n, read: next } : n)));
    markNotifRead(id, next).catch(loadNotifs);
  };

  const markAll = () => {
    markAllNotifsRead()
      .then(() => setNotifs((s) => s.map((n) => ({ ...n, read: true }))))
      .then(() => showToast('All notifications marked as read'))
      .catch(() => showToast('Could not update notifications'));
  };

  const openTarget = (n) => {
    if (!n.read) {
      setNotifs((s) => s.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
      markNotifRead(n.id, true).catch(() => {});
    }
    navigate(n.target);
  };

  // Close mobile sidebar on resize to desktop
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth >= 1024) setSidebarOpen(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const pages = useMemo(
    () => ({
      dashboard: <Dashboard />,
      project: <ProjectDetails />,
      task: <TaskDetails taskId={detail} />,
      team: <TeamDetails employeeId={detail} />,
      budget: <BudgetDetails openBudgetModal={(mode, budgetId) => setBudgetModal({ mode, budgetId })} />,
      reports: <Reports />,
      notifications: (
        <Notifications
          notifs={notifs}
          onToggleRead={toggleRead}
          onMarkAll={markAll}
          onOpenTarget={openTarget}
          openPrefs={() => setPrefsOpen(true)}
        />
      ),
      admin: <AdminModules initialTab={detail === 'user-access' ? 'user-access' : null} />,
      settings: <Settings />,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [role, notifs, detail]
  );

  // Current module's access level for the top-bar badge
  const level = accessLevel(page, role);

  return (
    <div className="bg-[#D3DAD9] min-h-screen">
      <TopBar
        unread={unread}
        onToggleSidebar={() => {
          if (window.innerWidth < 1024) setSidebarOpen((v) => !v);
          else setSidebarCollapsed((v) => !v);
        }}
      />

      <Sidebar
        open={sidebarOpen}
        collapsed={sidebarCollapsed}
        onClose={() => setSidebarOpen(false)}
        unread={unread}
      />

      <main className={`pt-14 min-h-screen transition-all duration-200 ${sidebarCollapsed ? 'lg:pl-0' : 'lg:pl-60'}`}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24">
          {/* Access-level ribbon for the current module */}
          <div className="mb-4 flex flex-wrap items-center gap-2 text-[11px]">
            <span className="font-bold uppercase tracking-wider text-[#44444E]">
              {user?.full_name} · {role}
            </span>
            <span className="text-[#37353E]/30">/</span>
            <PathCrumbs />
            <span className="px-2 py-0.5 rounded-md border border-[#37353E]/15 bg-white font-bold text-[#37353E]">
              Access: {level}
            </span>
            {workload.warning && (
              <span
                title="Combined workload across all your projects exceeds 100%"
                className="px-2 py-0.5 rounded-md border border-amber-300 bg-amber-50 font-bold text-amber-700"
              >
                Workload {workload.total}% — over 100%
              </span>
            )}
          </div>

          {pages[page] || pages.dashboard}
        </div>
      </main>

      <ProjectWizard />

      <Modals
        budgetModal={budgetModal}
        onCloseBudget={() => setBudgetModal(null)}
        prefsOpen={prefsOpen}
        onClosePrefs={() => setPrefsOpen(false)}
      />
    </div>
  );
}

/** Login gate: no user → Login screen; otherwise the workspace. */
function Gate() {
  const { user, authReady } = useApp();
  if (!authReady && !user) {
    return (
      <div className="min-h-screen bg-[#37353E] flex items-center justify-center text-white text-sm font-semibold">
        Loading AnalyZenith…
      </div>
    );
  }
  if (!user) return <Login />;
  return <Workspace />;
}

export default function App() {
  return (
    <AppProvider>
      <RealtimeSyncProvider>
        <Gate />
      </RealtimeSyncProvider>
    </AppProvider>
  );
}