import { useEffect, useMemo, useState } from 'react';
import { Chart as ChartJS, CategoryScale, LinearScale, BarElement, ArcElement, Tooltip, Legend } from 'chart.js';
import { Bar, Doughnut } from 'react-chartjs-2';
import { FileSpreadsheet, FileDown, Loader2 } from 'lucide-react';
import { useApp, ProgressBar } from '../ui';
import { getRequest } from '../api';
import { fmtUSD } from '../data';
import { useLiveSync } from '../realtime';

ChartJS.register(CategoryScale, LinearScale, BarElement, ArcElement, Tooltip, Legend);

const EMPTY = 'text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-6 text-center';

// Every tab below is backed by a real endpoint — there are no static decks.
const TABS = [
  { id: 'budget', label: 'Budget report', subject: 'Approved vs actual spend by project' },
  { id: 'projects', label: 'Project status report', subject: 'Status distribution across your projects' },
  { id: 'tasks', label: 'Task status report', subject: 'Where every task in scope currently stands' },
  { id: 'team', label: 'Employee performance', subject: 'Completed vs assigned tasks per person', internalOnly: true },
];

const PROJECT_STATUSES = ['Initiation', 'Budgeted', 'Active Development', 'Testing & QA', 'Deployed & Monitoring', 'Closed'];
const TASK_STATUSES = ['To Do', 'In Progress', 'In Review', 'Completed', 'Blocked'];

const statusTone = (s) =>
  s === 'Completed' || s === 'Closed' || s === 'Deployed & Monitoring'
    ? 'bg-emerald-50 text-emerald-700'
    : s === 'Blocked'
      ? 'bg-rose-50 text-rose-700'
      : s === 'In Progress' || s === 'Testing & QA'
        ? 'bg-blue-50 text-blue-700'
        : 'bg-amber-50 text-amber-700';

export default function Reports() {
  const { role, showToast, activeProject, navigate, setActiveProject } = useApp();

  // Report rows are real entities — click through to their detail page.
  const openProjectByCode = (code) => {
    const hit = projects.find((p) => p.project_code === code);
    if (hit) setActiveProject(hit.id);
    navigate('project');
  };
  const openProjectById = (id) => { setActiveProject(id); navigate('project'); };

  const [tab, setTab] = useState('budget');
  const [proj, setProj] = useState('All');
  const [status, setStatus] = useState('All');
  const [loading, setLoading] = useState(true);

  const [projects, setProjects] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [budgets, setBudgets] = useState([]);
  const [users, setUsers] = useState([]);

  const tabs = TABS.filter((t) => !t.internalOnly || role !== 'Client');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    // Core data first; /users/ (internal directory) is fetched separately so
    // a 403 for Client callers cannot blank the whole report page.
    Promise.all([
      getRequest('/projects/'),
      getRequest('/tasks/'),
      getRequest(`/budgets/${activeProject?.id ? `?project=${activeProject.id}` : ''}`),
    ])
      .then(([p, t, b]) => {
        if (!alive) return;
        const pick = (x) => (Array.isArray(x) ? x : x.results || []);
        setProjects(pick(p));
        setTasks(pick(t));
        setBudgets(pick(b));
      })
      .catch(() => { if (!alive) return; setProjects([]); setTasks([]); setBudgets([]); })
      .finally(() => { if (alive) setLoading(false); });
    getRequest('/users/')
      .then((u) => { if (alive) setUsers(Array.isArray(u) ? u : u.results || []); })
      .catch(() => { if (alive) setUsers([]); });
    return () => { alive = false; };
  }, [activeProject?.id]);

  // Real-time (item 7): silent in-place refetch on live events / polling
  // ticks — charts update without a reload or a spinner flash.
  const silentRefresh = () => {
    Promise.all([
      getRequest('/projects/'),
      getRequest('/tasks/'),
      getRequest(`/budgets/${activeProject?.id ? `?project=${activeProject.id}` : ''}`),
    ])
      .then(([p, t, b]) => {
        const pick = (x) => (Array.isArray(x) ? x : x.results || []);
        setProjects(pick(p));
        setTasks(pick(t));
        setBudgets(pick(b));
      })
      .catch(() => { /* keep last data */ });
  };
  useLiveSync(['project', 'task', 'budget'], silentRefresh);

  // Project Switcher pins the scope; everything below honours it.
  const scopedProjects = useMemo(
    () => (activeProject ? projects.filter((p) => p.id === activeProject.id) : projects),
    [projects, activeProject],
  );
  const scopedTasks = useMemo(
    () => (activeProject ? tasks.filter((t) => t.project_id === activeProject.id) : tasks),
    [tasks, activeProject],
  );

  useEffect(() => {
    setProj('All');
    setStatus('All');
  }, [tab, activeProject?.id]);

  const projectNames = scopedProjects.map((p) => p.name);
  const codeByName = useMemo(
    () => new Map(scopedProjects.map((p) => [p.name, p.project_code])),
    [scopedProjects],
  );

  // ---- filters (all real) ------------------------------------------------
  const fProjects = useMemo(
    () => scopedProjects.filter((p) => (proj === 'All' || p.name === proj)
      && (status === 'All' || p.status === status)),
    [scopedProjects, proj, status],
  );
  const fTasks = useMemo(
    () => scopedTasks.filter((t) => (proj === 'All' || t.project_code === codeByName.get(proj))
      && (status === 'All' || t.status === status)),
    [scopedTasks, proj, status, codeByName],
  );
  const fBudgets = useMemo(
    () => budgets.filter((b) => proj === 'All' || b.project_name === proj),
    [budgets, proj],
  );

  // ---- derived series ----------------------------------------------------
  const budgetLabels = fBudgets.map((b) => b.project_code || b.project_name);
  const barData = {
    labels: budgetLabels.length ? budgetLabels : ['No data'],
    datasets: [
      {
        label: 'Approved (₹)',
        data: budgetLabels.length ? fBudgets.map((b) => Number(b.total_amount)) : [0],
        backgroundColor: '#37353E', borderRadius: 6,
      },
      {
        label: 'Actual (₹)',
        data: budgetLabels.length ? fBudgets.map((b) => Number(b.spent_amount)) : [0],
        backgroundColor: '#715A5A', borderRadius: 6,
      },
    ],
  };

  const statusCounts = (rows, key) => {
    const map = new Map();
    rows.forEach((r) => map.set(r[key], (map.get(r[key]) || 0) + 1));
    return [...map.entries()];
  };

  const projectSplit = statusCounts(fProjects, 'status');
  const doughnutData = {
    labels: projectSplit.length ? projectSplit.map(([s]) => s) : ['No projects yet'],
    datasets: [{
      data: projectSplit.length ? projectSplit.map(([, n]) => n) : [1],
      backgroundColor: projectSplit.length
        ? ['#715A5A', '#37353E', '#44444E', '#10b981', '#d97706', '#94a3b8']
        : ['#D3DAD9'],
      borderColor: '#ffffff', borderWidth: 2,
    }],
  };

  const taskSplit = statusCounts(fTasks, 'status');
  const taskBarData = {
    labels: TASK_STATUSES,
    datasets: [{
      label: 'Tasks',
      data: TASK_STATUSES.map((s) => taskSplit.find(([k]) => k === s)?.[1] || 0),
      backgroundColor: ['#94a3b8', '#37353E', '#715A5A', '#10b981', '#e11d48'],
      borderRadius: 6,
    }],
  };

  const teamRows = useMemo(
    () => users
      .filter((u) => u.role_name !== 'Client')
      .sort((a, b) => (b.performance_pct || 0) - (a.performance_pct || 0)),
    [users],
  );
  const teamBarData = {
    labels: teamRows.length ? teamRows.map((u) => u.full_name) : ['No data'],
    datasets: [
      {
        label: 'Assigned',
        data: teamRows.length ? teamRows.map((u) => u.tasks_assigned || 0) : [0],
        backgroundColor: '#D3DAD9', borderRadius: 6,
      },
      {
        label: 'Completed',
        data: teamRows.length ? teamRows.map((u) => u.tasks_completed || 0) : [0],
        backgroundColor: '#715A5A', borderRadius: 6,
      },
    ],
  };

  // ---- KPIs, derived only from the rows we fetched -----------------------
  const totalApproved = budgets.reduce((s, b) => s + Number(b.total_amount || 0), 0);
  const totalSpent = budgets.reduce((s, b) => s + Number(b.spent_amount || 0), 0);
  const doneTasks = scopedTasks.filter((t) => t.status === 'Completed').length;
  const completion = scopedTasks.length ? Math.round((doneTasks / scopedTasks.length) * 100) : 0;

  const exportCsv = () => {
    let rows;
    let header;
    if (tab === 'budget') {
      header = 'Project,Approved,Actual,Remaining,Status';
      rows = fBudgets.map((b) => [
        b.project_code, Number(b.total_amount), Number(b.spent_amount),
        Number(b.total_amount) - Number(b.spent_amount), b.status,
      ]);
    } else if (tab === 'projects') {
      header = 'Project Code,Name,Manager,Client,Status,Progress %,Tasks';
      rows = fProjects.map((p) => [
        p.project_code, p.name, p.manager_name, p.client_name, p.status,
        p.completion_percentage, p.tasks_total,
      ]);
    } else if (tab === 'tasks') {
      header = 'Task Code,Title,Project,Assignee,Priority,Status,Due Date';
      rows = fTasks.map((t) => [
        t.task_code, t.title, t.project_code, t.assignee_name || 'Unassigned',
        t.priority, t.status, t.due_date || '',
      ]);
    } else {
      header = 'Employee,Role,Department,Assigned,Completed,Performance %,Availability';
      rows = teamRows.map((u) => [
        u.full_name, u.role_name, u.department_name || '',
        u.tasks_assigned || 0, u.tasks_completed || 0, u.performance_pct || 0, u.availability,
      ]);
    }
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [header, ...rows.map((r) => r.map(esc).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = `analyzenith_${tab}_report.csv`;
    a.click();
    showToast(`Exported ${rows.length} row${rows.length === 1 ? '' : 's'} to CSV`);
  };

  const activeTab = tabs.find((t) => t.id === tab) || tabs[0];
  const statusOptions = tab === 'projects' ? PROJECT_STATUSES : tab === 'tasks' ? TASK_STATUSES : null;
  const hasRows = tab === 'budget' ? fBudgets.length : tab === 'projects' ? fProjects.length
    : tab === 'tasks' ? fTasks.length : teamRows.length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#37353E] flex items-center gap-2">
            {role} Reports &amp; Analytics
            {activeProject && (
              <span className="font-mono text-[11px] font-bold bg-[#715A5A] text-white px-2 py-0.5 rounded-md">
                {activeProject.project_code}
              </span>
            )}
          </h2>
          <p className="text-xs text-[#44444E]">
            {activeProject
              ? `Scoped to ${activeProject.name} — use the Project Switcher to change scope.`
              : 'Every figure below is read live from the API for the projects in your scope.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button" onClick={exportCsv} disabled={!hasRows}
            className="px-3 py-2 rounded-xl text-xs font-semibold bg-white text-[#37353E] border border-[#37353E]/15 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" /> Export Excel
          </button>
          <button
            type="button" onClick={() => { showToast('Opened the print dialog — choose “Save as PDF”.'); window.print(); }}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white inline-flex items-center gap-1.5"
          >
            <FileDown className="w-3.5 h-3.5" /> Download PDF
          </button>
        </div>
      </div>

      {/* Item 3 — project analytics cards; click scopes every chart to it */}
      {!loading && projects.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">
              Projects
              <span className="ml-2 font-semibold normal-case tracking-normal text-[#44444E]/70">
                {activeProject ? `· ${activeProject.name} selected` : '· click a card to load that project’s analytics'}
              </span>
            </h3>
            {activeProject && (
              <button
                type="button"
                onClick={() => setActiveProject('all')}
                title="Show analytics across all projects in scope"
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#37353E] text-white hover:bg-[#2C2A33]"
              >
                ← All projects
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {projects.map((p) => {
              const pct = Math.round(Number(p.completion_percentage) || 0);
              const active = activeProject?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActiveProject(p.id)}
                  title={`Load the ${p.project_code} analytics`}
                  className={`text-left bg-white rounded-2xl border p-4 shadow-sm transition-all ${
                    active
                      ? 'border-[#715A5A] ring-2 ring-[#715A5A]/25'
                      : 'border-[#37353E]/15 hover:border-[#715A5A]/50 hover:shadow-md'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-bold text-[#37353E] truncate">{p.name}</p>
                    <span className="font-mono text-[10px] font-bold bg-[#D3DAD9] text-[#37353E] px-1.5 py-0.5 rounded shrink-0">
                      {p.project_code}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${statusTone(p.status)}`}>
                      {p.status}
                    </span>
                    <span className="text-[10px] font-semibold text-[#44444E]">
                      {p.tasks_completed ?? 0}/{p.tasks_total ?? 0} tasks
                    </span>
                  </div>
                  <div className="mt-2.5 flex items-center gap-2">
                    <ProgressBar
                      pct={pct}
                      color={pct >= 100 ? '#10b981' : pct >= 50 ? '#715A5A' : '#d97706'}
                      h="h-1.5"
                    />
                    <span className="text-[10px] font-bold text-[#44444E] w-9 text-right">{pct}%</span>
                  </div>
                  <p className="mt-1.5 text-[10px] text-[#44444E] truncate">
                    {p.manager_name ? `Manager · ${p.manager_name}` : ''}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* KPI strip — derived from the fetched rows */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          ['Projects in scope', scopedProjects.length, 'text-[#37353E]'],
          ['Tasks in scope', scopedTasks.length, 'text-[#37353E]'],
          ['Task completion', `${completion}%`, 'text-[#715A5A]'],
          ['Spend / Approved', `${fmtUSD(totalSpent)} / ${fmtUSD(totalApproved)}`, 'text-[#37353E]'],
        ].map(([label, value, cls]) => (
          <div key={label} className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm">
            <p className="text-[11px] font-semibold text-[#44444E]">{label}</p>
            <p className={`text-xl font-bold mt-1 ${cls}`}>{loading ? '—' : value}</p>
          </div>
        ))}
      </section>

      {/* Report selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {tabs.map((t, idx) => (
          <button
            key={t.id} type="button" onClick={() => setTab(t.id)}
            className={`text-left p-3.5 rounded-2xl border transition-all ${
              t.id === tab
                ? 'bg-[#37353E] text-white border-[#37353E] shadow-sm'
                : 'bg-white text-[#37353E] border-[#37353E]/15 hover:border-[#715A5A]'
            }`}
          >
            <p className={`text-[10px] font-bold uppercase tracking-wider ${t.id === tab ? 'text-[#D3DAD9]' : 'text-[#715A5A]'}`}>
              Report {idx + 1}
            </p>
            <p className="text-xs font-bold mt-1 leading-snug">{t.label}</p>
          </button>
        ))}
      </div>

      {/* Filters */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-4 flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#715A5A]">Project</p>
          <select
            value={proj} onChange={(e) => { setProj(e.target.value); setStatus('All'); }}
            className="rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 px-3 py-2 text-xs font-semibold text-[#37353E]"
          >
            <option value="All">All projects</option>
            {projectNames.map((p) => <option key={p}>{p}</option>)}
          </select>
        </div>
        {statusOptions && (
          <div className="space-y-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-[#715A5A]">Status</p>
            <select
              value={status} onChange={(e) => setStatus(e.target.value)}
              className="rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 px-3 py-2 text-xs font-semibold text-[#37353E]"
            >
              <option value="All">All statuses</option>
              {statusOptions.map((s) => <option key={s}>{s}</option>)}
            </select>
          </div>
        )}
        <button
          type="button"
          onClick={() => { setProj('All'); setStatus('All'); }}
          className="rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/35 hover:bg-[#D3DAD9]/60 px-3 py-2 text-xs font-bold text-[#37353E]"
        >
          Reset Filters
        </button>
        <p className="text-[11px] text-[#44444E] ml-auto">{activeTab.subject}</p>
      </section>

      {loading ? (
        <p className="flex items-center gap-2 text-xs text-[#44444E] py-6">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading report data…
        </p>
      ) : (
        <>
          {/* Charts */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {tab === 'budget' && (
              <div className="lg:col-span-12 min-w-0 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#37353E]">Approved vs Actual Spend</h3>
                {fBudgets.length ? (
                  <div className="relative h-60 w-full min-w-0">
                    <Bar data={barData} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { y: { beginAtZero: true } } }} />
                  </div>
                ) : (
                  <p className={EMPTY}>
                    No budgets in this scope yet — a budget appears once an Admin or Manager creates a project
                    with a baseline budget.
                  </p>
                )}
              </div>
            )}

            {tab === 'projects' && (
              <>
                <div className="lg:col-span-5 min-w-0 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#37353E]">Project Health Split</h3>
                  {fProjects.length ? (
                    <div className="relative h-60 w-full min-w-0 [&>canvas]:max-w-full">
                      <Doughnut data={doughnutData} options={{ responsive: true, maintainAspectRatio: false, cutout: '64%', plugins: { legend: { position: 'bottom' } } }} />
                    </div>
                  ) : (
                    <p className={EMPTY}>No projects in this scope yet.</p>
                  )}
                </div>
                <div className="lg:col-span-7 min-w-0 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#37353E]">Completion by Status</h3>
                  {fProjects.length ? (
                    <div className="space-y-3">
                      {projectSplit.map(([s, n]) => {
                        const pct = Math.round((n / fProjects.length) * 100);
                        return (
                          <div key={s} className="space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="font-bold text-[#37353E]">{s}</span>
                              <span className="text-[#44444E]">{n} project{n === 1 ? '' : 's'} ({pct}%)</span>
                            </div>
                            <div className="h-2 bg-[#D3DAD9] rounded-full overflow-hidden">
                              <div className="h-full bg-[#715A5A]" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className={EMPTY}>No projects in this scope yet.</p>
                  )}
                </div>
              </>
            )}

            {tab === 'tasks' && (
              <div className="lg:col-span-12 min-w-0 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#37353E]">Task Status Distribution</h3>
                {fTasks.length ? (
                  <div className="relative h-60 w-full min-w-0">
                    <Bar data={taskBarData} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }} />
                  </div>
                ) : (
                  <p className={EMPTY}>No tasks in this scope yet.</p>
                )}
              </div>
            )}

            {tab === 'team' && (
              <div className="lg:col-span-12 min-w-0 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#37353E]">Assigned vs Completed Tasks</h3>
                {teamRows.length ? (
                  <div className="relative h-60 w-full min-w-0">
                    <Bar data={teamBarData} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }} />
                  </div>
                ) : (
                  <p className={EMPTY}>No team members with assigned tasks yet.</p>
                )}
              </div>
            )}
          </section>

          {/* Detail table */}
          <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[640px]">
              <thead>
                <tr className="bg-[#37353E] text-white text-[11px] uppercase tracking-wider">
                  {tab === 'budget' && (<>
                    <th className="py-3 px-4">Project</th>
                    <th className="py-3 px-3">Approved</th>
                    <th className="py-3 px-3">Actual</th>
                    <th className="py-3 px-3">Remaining</th>
                    <th className="py-3 px-4 text-right">Status</th>
                  </>)}
                  {tab === 'projects' && (<>
                    <th className="py-3 px-4">Project</th>
                    <th className="py-3 px-3">Manager / Client</th>
                    <th className="py-3 px-3">Progress</th>
                    <th className="py-3 px-3">Tasks</th>
                    <th className="py-3 px-4 text-right">Status</th>
                  </>)}
                  {tab === 'tasks' && (<>
                    <th className="py-3 px-4">Task</th>
                    <th className="py-3 px-3">Assignee</th>
                    <th className="py-3 px-3">Priority</th>
                    <th className="py-3 px-3">Due</th>
                    <th className="py-3 px-4 text-right">Status</th>
                  </>)}
                  {tab === 'team' && (<>
                    <th className="py-3 px-4">Employee</th>
                    <th className="py-3 px-3">Department</th>
                    <th className="py-3 px-3">Assigned / Done</th>
                    <th className="py-3 px-3">Availability</th>
                    <th className="py-3 px-4 text-right">Performance</th>
                  </>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
                {tab === 'budget' && fBudgets.map((b) => (
                  <tr
                    key={b.id}
                    onClick={() => openProjectByCode(b.project_code)}
                    title={`Open ${b.project_code} in Project Details`}
                    className="hover:bg-[#D3DAD9]/20 cursor-pointer"
                  >
                    <td className="py-3 px-4 font-bold text-[#37353E]">
                      {b.project_name}
                      <div className="font-mono font-normal text-[10px] text-[#44444E]">{b.project_code}</div>
                    </td>
                    <td className="py-3 px-3 font-semibold text-[#37353E]">{fmtUSD(Number(b.total_amount))}</td>
                    <td className="py-3 px-3 font-semibold text-[#37353E]">{fmtUSD(Number(b.spent_amount))}</td>
                    <td className="py-3 px-3 text-[#44444E]">{fmtUSD(Number(b.total_amount) - Number(b.spent_amount))}</td>
                    <td className="py-3 px-4 text-right">
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${statusTone(b.status)}`}>{b.status}</span>
                    </td>
                  </tr>
                ))}

                {tab === 'projects' && fProjects.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => openProjectById(p.id)}
                    title={`Open ${p.name} in Project Details`}
                    className="hover:bg-[#D3DAD9]/20 cursor-pointer"
                  >
                    <td className="py-3 px-4 font-bold text-[#37353E]">
                      {p.name}
                      <div className="font-mono font-normal text-[10px] text-[#44444E]">{p.project_code}</div>
                    </td>
                    <td className="py-3 px-3 text-[#44444E]">
                      {p.manager_name}
                      <div className="text-[10px]">Client: {p.client_name}</div>
                    </td>
                    <td className="py-3 px-3 font-semibold text-[#37353E]">{Math.round(Number(p.completion_percentage) || 0)}%</td>
                    <td className="py-3 px-3 text-[#44444E]">{p.tasks_completed}/{p.tasks_total}</td>
                    <td className="py-3 px-4 text-right">
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${statusTone(p.status)}`}>{p.status}</span>
                    </td>
                  </tr>
                ))}

                {tab === 'tasks' && fTasks.map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => navigate('task', t.id)}
                    title={`Open ${t.task_code} in Task Details`}
                    className="hover:bg-[#D3DAD9]/20 cursor-pointer"
                  >
                    <td className="py-3 px-4 font-bold text-[#37353E]">
                      {t.title}
                      <div className="font-mono font-normal text-[10px] text-[#44444E]">{t.task_code}</div>
                    </td>
                    <td className="py-3 px-3 text-[#44444E]">{t.assignee_name || 'Unassigned'}</td>
                    <td className="py-3 px-3 text-[#44444E]">{t.priority}</td>
                    <td className="py-3 px-3 text-[#44444E]">{t.due_date || '—'}</td>
                    <td className="py-3 px-4 text-right">
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${statusTone(t.status)}`}>{t.status}</span>
                    </td>
                  </tr>
                ))}

                {tab === 'team' && teamRows.map((u) => (
                  <tr
                    key={u.id}
                    onClick={() => navigate('team', u.id)}
                    title={`Open ${u.full_name} in Team Details`}
                    className="hover:bg-[#D3DAD9]/20 cursor-pointer"
                  >
                    <td className="py-3 px-4 font-bold text-[#37353E]">
                      {u.full_name}
                      <div className="font-normal text-[10px] text-[#44444E]">{u.role_name}</div>
                    </td>
                    <td className="py-3 px-3 text-[#44444E]">{u.department_name || '—'}</td>
                    <td className="py-3 px-3 text-[#44444E]">{u.tasks_assigned || 0} / {u.tasks_completed || 0}</td>
                    <td className="py-3 px-3 text-[#44444E]">{u.availability}</td>
                    <td className="py-3 px-4 text-right font-bold text-[#715A5A]">{u.performance_pct || 0}%</td>
                  </tr>
                ))}

                {!hasRows && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-[#44444E]">
                      No rows match your filters — this report fills in as projects and tasks are created.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}
