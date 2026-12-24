import { useEffect, useState } from 'react';
import { Layers, PieChart, CalendarClock, TrendingUp, BellDot, ChevronLeft, ChevronRight, FolderOpen, FolderPlus } from 'lucide-react';
import { useApp, Ring, ProgressBar } from '../ui';
import { canCreateProject } from '../access';
import { getRequest } from '../api';
import { fetchNotifications } from '../notifications';
import { useLiveSync } from '../realtime';

const PROGRESS_BARS = ['#715A5A', '#44444E', 'rgba(113,90,90,0.75)'];
const fmtDue = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export default function Dashboard() {
  const { navigate, role, myProjects, activeProject, setActiveProject, openProjectWizard, workload, refreshProjects } = useApp();
  const [pageIdx, setPageIdx] = useState(0);
  const [taskStats, setTaskStats] = useState({}); // project_id -> {total, done}
  const [taskRows, setTaskRows] = useState([]);   // raw rows → upcoming deadlines
  const [notifs, setNotifs] = useState([]);       // latest 4 API notifications

  // Per-project task progress (RBAC-scoped by the backend)
  const loadStats = () => {
    getRequest('/tasks/')
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : rows.results || [];
        const map = {};
        list.forEach((t) => {
          const key = t.project_id;
          if (!map[key]) map[key] = { total: 0, done: 0 };
          map[key].total += 1;
          if (t.status === 'Completed') map[key].done += 1;
        });
        setTaskRows(list);
        setTaskStats(map);
      })
      .catch(() => { /* keep zeroed stats */ });
  };
  useEffect(loadStats, [myProjects]); // eslint-disable-line react-hooks/exhaustive-deps

  // Recent notifications preview (same feed as the bell badge)
  const loadNotifs = () => {
    fetchNotifications()
      .then((rows) => setNotifs(rows.slice(0, 4)))
      .catch(() => { /* keep empty */ });
  };
  useEffect(() => { loadNotifs(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time (item 7): live events / polling ticks refresh the rings,
  // deadlines and notification preview in place — never a page reload.
  useLiveSync(['task', 'project', 'notification'], () => {
    loadStats();
    loadNotifs();
    if (typeof refreshProjects === 'function') refreshProjects();
  });

  // Live scope: the user's own projects (Project Switcher aware).
  // No static fallback — an empty workspace renders empty states below.
  const projects = myProjects.map((p) => ({
    id: p.id,
    name: p.name, code: p.project_code, status: p.status, my_role: p.my_role,
    given: taskStats[p.id]?.total ?? p.tasks_total ?? 0,
    completed: taskStats[p.id]?.done ?? 0,
  }));
  const perPage = 2;
  const pageCount = Math.max(1, Math.ceil(projects.length / perPage));
  const safeIdx = Math.min(pageIdx, pageCount - 1);
  const slice = projects.slice(safeIdx * perPage, safeIdx * perPage + perPage);

  // Tapping a summary / progress card scopes to that project and opens its page
  const openProject = (id) => {
    if (id) setActiveProject(id);
    navigate('project');
  };

  // Live Given/Completed for the rings + progress bars
  const pctOf = (p) => (p.given > 0 ? Math.round((p.completed / p.given) * 100) : 0);
  const rings = projects.slice(0, 2).map((p) => ({ id: p.id, name: p.code || p.name, pct: pctOf(p), given: p.given, completed: p.completed }));
  const progressList = projects.slice(0, 3).map((p, i) => ({
    id: p.id,
    name: p.name, pct: pctOf(p), given: p.given, completed: p.completed, bar: PROGRESS_BARS[i % PROGRESS_BARS.length],
  }));

  // Upcoming deadlines from real tasks (nearest due dates first)
  const deadlines = taskRows
    .filter((t) => t.due_date && t.status !== 'Completed')
    .sort((a, b) => (a.due_date < b.due_date ? -1 : 1))
    .slice(0, 3)
    .map((t) => ({
      title: `${t.project_code || 'Project'} — ${t.title}`,
      meta: `Due ${fmtDue(t.due_date)} · ${t.assignee_name || 'Unassigned'}`,
      tag: t.priority,
      tone: ['Critical', 'High'].includes(t.priority) ? 'rose' : 'amber',
      // Open THAT task (not the default one) — navigate() takes {page, id}.
      target: { page: 'task', id: t.id },
    }));

  const mayCreate = canCreateProject(role);

  return (
    <div className="space-y-6">
      {/* Page intro strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-[#37353E]">Workspace Overview</h2>
          <p className="text-xs text-[#44444E]">Live project summaries, progress rings, upcoming deadlines, and recent alerts.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mayCreate && (
            <button
              type="button" onClick={openProjectWizard}
              title="Create New Project (Admin & Manager only)"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white shadow-xs transition-all"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Create New Project</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => (activeProject ? openProject(activeProject.id) : navigate('project'))}
            title={activeProject ? `Open ${activeProject.project_code} in Project Details` : 'Open Project Details'}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-[#37353E] border border-[#37353E]/15 hover:bg-slate-50 shadow-xs transition-all"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#715A5A]" />
            <span>Open Project</span>
          </button>
        </div>
      </div>

      {/* Over-allocation warning (combined workload >100%) */}
      {workload.warning && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-800">
          <TrendingUp className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
          <div>
            <p className="font-bold">Combined workload: {workload.total}% — over the 100% limit</p>
            <p className="text-[11px] mt-0.5">
              You are allocated across multiple projects above capacity. Open a project to review its allocations,
              or ask a Manager to rebalance.
            </p>
          </div>
        </div>
      )}

      {/* Row 1: summary carousel + progress rings */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-stretch">
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 flex flex-col justify-between space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#715A5A]" />
              <span>Summary Cards</span>
            </h3>
            <span className="text-[11px] font-semibold text-[#44444E] bg-[#D3DAD9]/50 px-2.5 py-0.5 rounded-full">
              Page {safeIdx + 1} of {pageCount}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
            {!slice.length && (
              <p className="sm:col-span-2 text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-6 text-center">
                No projects in your scope yet — they appear here once an Admin or Manager creates them.
              </p>
            )}
            {slice.map((p) => {
              const pct = p.given > 0 ? Math.round((p.completed / p.given) * 100) : 0;
              return (
                <div
                  key={p.id} onClick={() => openProject(p.id)}
                  title={`Open ${p.name}`}
                  className="cursor-pointer p-3.5 rounded-xl border border-[#37353E]/12 bg-[#D3DAD9]/20 hover:border-[#715A5A] transition-all flex flex-col justify-between space-y-2.5"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-block px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#37353E] text-white">{p.status}</span>
                      {p.code && (
                        <span className="font-mono text-[10px] font-bold text-[#715A5A] truncate">{p.code}</span>
                      )}
                    </div>
                    <p className="text-xs font-bold text-[#37353E] mt-1.5">{p.name}</p>
                    {p.my_role && <p className="text-[10px] text-[#44444E] mt-0.5">My role: {p.my_role}</p>}
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-[11px] text-[#44444E]">
                      <span>Given: <strong className="text-[#37353E]">{p.given}</strong></span>
                      <span>Done: <strong className="text-[#715A5A]">{p.completed}</strong></span>
                    </div>
                    <ProgressBar pct={pct} h="h-1.5" />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="pt-3 border-t border-[#D3DAD9]/60 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setPageIdx((safeIdx + pageCount - 1) % pageCount)}
              className="p-1.5 rounded-lg border border-[#37353E]/15 hover:bg-[#D3DAD9]/40 text-[#37353E] transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1.5">
              {Array.from({ length: pageCount }).map((_, i) => (
                <button
                  key={i} type="button" onClick={() => setPageIdx(i)}
                  className={`h-2 rounded-full transition-all ${i === safeIdx ? 'bg-[#715A5A] w-5' : 'w-2 bg-[#D3DAD9]'}`}
                  aria-label={`Page ${i + 1}`}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={() => setPageIdx((safeIdx + 1) % pageCount)}
              className="p-1.5 rounded-lg border border-[#37353E]/15 hover:bg-[#D3DAD9]/40 text-[#37353E] transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </section>

        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 flex flex-col justify-between space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <PieChart className="w-4 h-4 text-[#715A5A]" />
              <span>Progress Cards</span>
            </h3>
            <span className="text-[11px] font-medium text-[#44444E]">Active Sprint Focus</span>
          </div>

          <div className="grid grid-cols-2 gap-3.5 flex-1 items-center">
            {!rings.length && (
              <p className="col-span-2 text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-6 text-center">
                No progress to show yet — progress rings appear once your projects have tasks.
              </p>
            )}
            {rings.map((r, i) => (
              <div
                key={r.id} onClick={() => openProject(r.id)}
                title={`Open ${r.name}`}
                className="cursor-pointer p-4 rounded-xl border border-[#37353E]/12 bg-[#D3DAD9]/20 hover:border-[#715A5A]/50 transition-all flex flex-col items-center text-center space-y-2.5"
              >
                <p className="text-xs font-bold text-[#37353E]">{r.name}</p>
                <Ring pct={r.pct} color={i === 0 ? '#715A5A' : '#37353E'} />
                <div className="w-full space-y-1 text-[11px]">
                  <div className="flex justify-between text-[#44444E]">
                    <span>Given Tasks</span><strong className="text-[#37353E]">{r.given}</strong>
                  </div>
                  <div className="flex justify-between text-[#44444E]">
                    <span>Completed</span><strong className="text-[#715A5A]">{r.completed}</strong>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Row 2: deadlines + progress */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-stretch">
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-[#715A5A]" />
              <span>Upcoming Deadlines</span>
            </h3>
            <button type="button" onClick={() => navigate('task')} className="text-xs font-semibold text-[#715A5A] hover:underline">
              View Tasks
            </button>
          </div>
          <div className="space-y-2.5">
            {deadlines.map((d) => (
              <div
                key={d.title} onClick={() => navigate(d.target)}
                className="cursor-pointer p-3 rounded-xl border border-[#37353E]/12 hover:bg-[#D3DAD9]/25 flex items-center justify-between gap-3 transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#37353E] truncate">{d.title}</p>
                  <p className="text-[11px] text-[#44444E]">{d.meta}</p>
                </div>
                <span
                  className={`shrink-0 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                    d.tone === 'rose'
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : 'bg-amber-50 text-amber-700 border-amber-200'
                  }`}
                >
                  {d.tag}
                </span>
              </div>
            ))}
            {!deadlines.length && (
              <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
                No upcoming deadlines — every task in scope is completed.
              </p>
            )}
          </div>
        </section>

        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#715A5A]" />
              <span>Current Progress</span>
            </h3>
            <button type="button" onClick={() => navigate('project')} className="text-xs font-semibold text-[#715A5A] hover:underline">
              All Projects
            </button>
          </div>
          <div className="space-y-3.5">
            {!progressList.length && (
              <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-6 text-center">
                No projects to report on yet.
              </p>
            )}
            {progressList.map((p) => (
              <div key={p.id} onClick={() => openProject(p.id)} title={`Open ${p.name}`} className="space-y-1.5 cursor-pointer group">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-[#37353E] group-hover:text-[#715A5A]">{p.name}</span>
                  <span className="font-bold text-[#715A5A]">{p.pct}%</span>
                </div>
                <ProgressBar pct={p.pct} color={p.bar} />
                <p className="text-[11px] text-[#44444E]">
                  Given Tasks: <strong>{p.given}</strong> • Completed: <strong>{p.completed}</strong>
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Row 3: notifications preview */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
            <BellDot className="w-4 h-4 text-[#715A5A]" />
            <span>Recent Notifications</span>
          </h3>
          <button type="button" onClick={() => navigate('notifications')} className="text-xs font-semibold text-[#715A5A] hover:underline">
            Open Full Inbox →
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {notifs.map((n) => (
            <div
              key={n.id} onClick={() => navigate(n.target)}
              className={`cursor-pointer p-3 rounded-xl border transition-all ${
                n.read
                  ? 'border-[#37353E]/12 bg-[#D3DAD9]/15'
                  : 'border-[#715A5A]/45 bg-[#715A5A]/5'
              } hover:border-[#715A5A]`}
            >
              <div className="flex items-center justify-between text-[10px] mb-1">
                <span className="font-bold text-[#715A5A]">{n.cat}</span>
                <span className="text-[#44444E]">{n.time}</span>
              </div>
              <p className="text-xs font-bold text-[#37353E] truncate">{n.title}</p>
            </div>
          ))}
          {!notifs.length && (
            <div className="sm:col-span-2 bg-white rounded-2xl border border-[#37353E]/15 p-8 text-center text-xs text-[#44444E]">
              You are all caught up.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
