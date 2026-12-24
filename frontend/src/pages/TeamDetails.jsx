import { useEffect, useMemo, useState } from 'react';
import { Search, Copy, Users, AlertTriangle, Loader2, ChevronLeft, CalendarCheck2, LogIn, LogOut, ListTodo, ChevronDown, X } from 'lucide-react';
import { useApp, ProgressBar, copyText } from '../ui';
import { workloadLabel } from '../data';
import { canManageTeam, accessLevel, accessTone } from '../access';
import { getRequest, postRequest, patchRequest, ApiError } from '../api';
import { useLiveSync } from '../realtime';
import Avatar from '../Avatar';

const AVAIL_PILLS = ['All', 'Available', 'Busy', 'On Leave', 'In Meeting'];
const AVAIL_TONE = {
  Available: 'text-emerald-600 bg-emerald-50 border-emerald-200',
  Busy: 'text-amber-600 bg-amber-50 border-amber-200',
  'On Leave': 'text-rose-600 bg-rose-50 border-rose-200',
  'In Meeting': 'text-violet-600 bg-violet-50 border-violet-200',
};
// Live-status dot colours for the project member chips (item 3 / item 6).
const AVAIL_DOT = {
  Available: 'bg-emerald-500',
  Busy: 'bg-amber-500',
  'On Leave': 'bg-rose-500',
  'In Meeting': 'bg-violet-500',
};

export default function TeamDetails({ employeeId }) {
  // Deep link /team/:employeeId — full profile instead of the roster.
  if (employeeId) return <EmployeeProfile employeeId={employeeId} />;
  return <TeamRoster />;
}

function TeamRoster() {
  const { role, showToast, activeProject, navigate, setActiveProject, user } = useApp();

  // ---- live roster: real accounts from /api/users/ ------------------------
  const [members, setMembers] = useState([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [departments, setDepartments] = useState([]);

  const [query, setQuery] = useState('');
  const [dept, setDept] = useState('All');
  const [avail, setAvail] = useState('All');
  const [view, setView] = useState('card');
  const [savingId, setSavingId] = useState(null);

  // ---- live resource allocations for the active project scope -------------
  const [allocs, setAllocs] = useState([]);
  const [loadingAllocs, setLoadingAllocs] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoadingUsers(true);
    // GET /api/team/ - Clients are excluded; ?project_id= narrows to the
    // teammates of the active project (Employees only see their own scope).
    const teamQ = activeProject?.id ? `?project_id=${activeProject.id}` : '';
    Promise.all([getRequest(`/team/${teamQ}`), getRequest('/departments/')])
      .then(([users, depts]) => {
        if (!alive) return;
        setMembers(Array.isArray(users) ? users : users.results || []);
        setDepartments(Array.isArray(depts) ? depts : depts.results || []);
      })
      .catch(() => { if (alive) { setMembers([]); setDepartments([]); } })
      .finally(() => { if (alive) setLoadingUsers(false); });
    return () => { alive = false; };
  }, [activeProject?.id]);

  useEffect(() => {
    let alive = true;
    setLoadingAllocs(true);
    const q = activeProject?.id ? `?project=${activeProject.id}` : '';
    getRequest(`/allocations/${q}`)
      .then((rows) => { if (alive) setAllocs(Array.isArray(rows) ? rows : rows.results || []); })
      .catch(() => { if (alive) setAllocs([]); })
      .finally(() => { if (alive) setLoadingAllocs(false); });
    return () => { alive = false; };
  }, [activeProject?.id]);

  // ---- item 3: project cards (assigned members only, no Clients) ---------
  // Unscoped copies so the card strip stays complete while a single project
  // is selected in the Project Switcher. Members come from allocations
  // (assignment truth) joined with the roster for role/availability/avatar.
  const [cardData, setCardData] = useState({ projects: [], allocs: [], roster: [] });
  const loadCards = () => {
    const pick = (x) => (Array.isArray(x) ? x : x.results || []);
    Promise.all([
      getRequest('/projects/').catch(() => []),
      getRequest('/allocations/').catch(() => []),
      getRequest('/team/').catch(() => []),
    ])
      .then(([p, a, r]) => setCardData({ projects: pick(p), allocs: pick(a), roster: pick(r) }))
      .catch(() => { /* keep the last strip */ });
  };
  useEffect(() => { loadCards(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- expanded "Overall Task Management & Progress View" (item 3) -------
  const [expandedId, setExpandedId] = useState(null);
  const [expandedTasks, setExpandedTasks] = useState([]);
  const [loadingExpanded, setLoadingExpanded] = useState(false);

  const loadExpandedTasks = (pid) => {
    if (!pid) return;
    setLoadingExpanded(true);
    getRequest(`/tasks/?project=${pid}`)
      .then((t) => setExpandedTasks(Array.isArray(t) ? t : t.results || []))
      .catch(() => setExpandedTasks([]))
      .finally(() => setLoadingExpanded(false));
  };

  const toggleProject = (pid) => {
    if (expandedId === pid) {
      setExpandedId(null);
      setExpandedTasks([]);
      return;
    }
    setExpandedId(pid);
    setExpandedTasks([]);
    loadExpandedTasks(pid);
  };

  // Real-time (item 7): roster/allocations/task changes refresh the cards
  // (and the open progress view) silently.
  useLiveSync(['user', 'allocation', 'project', 'task', 'attendance'], () => {
    loadCards();
    if (expandedId) loadExpandedTasks(expandedId);
  });

  // Assigned members per project → [{uid, info, user}] (Clients never appear:
  // allocations only ever hold internal accounts and /team/ excludes Clients).
  const membersByProject = useMemo(() => {
    const byProject = new Map();
    cardData.allocs.forEach((a) => {
      if (!a.project_id || !a.user_id) return;
      if (!byProject.has(a.project_id)) byProject.set(a.project_id, new Map());
      const row = byProject.get(a.project_id);
      const cur = row.get(a.user_id) || { workload: 0, project_role: a.project_role };
      cur.workload += Number(a.workload_pct || 0);
      if (a.project_role) cur.project_role = a.project_role;
      row.set(a.user_id, cur);
    });
    return byProject;
  }, [cardData.allocs]);

  const rosterById = useMemo(
    () => new Map(cardData.roster.filter((u) => u.role_name !== 'Client').map((u) => [u.id, u])),
    [cardData.roster],
  );

  // Workload is derived from real allocations, summed per person.
  const workloadByName = useMemo(() => {
    const map = new Map();
    allocs.forEach((a) => {
      const key = a.user_name;
      map.set(key, (map.get(key) || 0) + Number(a.workload_pct || 0));
    });
    return map;
  }, [allocs]);

  const overAllocated = allocs.filter((a) => Number(a.workload_pct) > 100);
  const avgWorkload = allocs.length
    ? Math.round(allocs.reduce((s, a) => s + Number(a.workload_pct || 0), 0) / allocs.length)
    : 0;

  const canManage = canManageTeam(role); // false for Employee ('View')
  const level = accessLevel('team', role);
  const isInternal = role !== 'Client';

  // ---- self availability + attendance (accounts_attendance, UNIQUE user+date) ----
  const [myAvail, setMyAvail] = useState(user?.availability || 'Available');
  const [myRows, setMyRows] = useState([]);
  const [dayBusy, setDayBusy] = useState(false);
  const todayISO = new Date().toISOString().slice(0, 10);
  const todayRow = myRows.find((r) => r.date === todayISO) || null;

  useEffect(() => { setMyAvail(user?.availability || 'Available'); }, [user?.availability]);

  useEffect(() => {
    if (!isInternal) { setMyRows([]); return; }
    getRequest('/accounts/me/attendance/')
      .then((rows) => setMyRows(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => { /* the card degrades to a plain check-in button */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, user?.id]);

  // PATCH /api/accounts/me/status/ - my own availability flag.
  const setAvailability = async (value) => {
    const prev = myAvail;
    setMyAvail(value);
    try {
      await patchRequest('/accounts/me/status/', { availability: value });
      showToast(`You are now ${value}`);
    } catch (err) {
      setMyAvail(prev);
      showToast(err instanceof ApiError ? err.message : 'Could not update availability');
    }
  };

  // POST /api/accounts/me/attendance/ - today's check-in / check-out.
  const markAttendance = async (action) => {
    setDayBusy(true);
    try {
      const row = await postRequest('/accounts/me/attendance/', { action, status: 'Present' });
      setMyRows((rows) => [row, ...rows.filter((r) => r.date !== row.date)]);
      showToast(action === 'out' ? 'Checked out for today' : 'Checked in for today');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not record attendance');
    } finally {
      setDayBusy(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return members.filter((m) => {
      const mq = !q || [m.full_name, m.employee_code, m.designation, m.role_name, m.email]
        .some((v) => String(v || '').toLowerCase().includes(q));
      const md = dept === 'All' || m.department_name === dept;
      const ma = avail === 'All' || m.availability === avail;
      return mq && md && ma;
    });
  }, [members, query, dept, avail]);

  // Persisted write — PATCH /api/users/<id>/availability/ (Admin/Manager/Dept Head).
  const updateAvail = async (id, value) => {
    setSavingId(id);
    try {
      const updated = await patchRequest(`/users/${id}/availability/`, { availability: value });
      setMembers((cur) => cur.map((m) => (m.id === id ? { ...m, ...updated } : m)));
      showToast(`${updated.full_name || 'Member'} marked ${value}`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not update availability');
    } finally {
      setSavingId(null);
    }
  };

  const count = (v) => members.filter((m) => m.availability === v).length;
  const avgPerf = members.length
    ? Math.round(members.reduce((s, m) => s + (m.performance_pct || 0), 0) / members.length)
    : 0;

  const loading = loadingUsers || loadingAllocs;

  return (
    <div className="space-y-5">
      {/* Item 3 — project cards: assigned members only (no Clients); click a
          card to expand the Overall Task Management & Progress View. */}
      {cardData.projects.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">
              Project teams
              <span className="ml-2 font-semibold normal-case tracking-normal text-[#44444E]/70">
                {expandedId
                  ? '· click the card again (or ×) to collapse'
                  : '· click a card to open the overall progress view'}
              </span>
            </h3>
            {activeProject && (
              <button
                type="button"
                onClick={() => setActiveProject('all')}
                title="Show every project team in your scope"
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#37353E] text-white hover:bg-[#2C2A33]"
              >
                ← All projects
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {cardData.projects.map((p) => {
              const mem = membersByProject.get(p.id) || new Map();
              const rows = [...mem.entries()]
                .map(([uid, info]) => ({ uid, info, user: rosterById.get(uid) }))
                .filter((x) => x.user);
              const isOpen = expandedId === p.id;
              return (
                <article
                  key={p.id}
                  onClick={() => toggleProject(p.id)}
                  title={`Overall Task Management & Progress — ${p.name}`}
                  className={`cursor-pointer bg-white rounded-2xl border p-4 shadow-sm transition-all ${
                    isOpen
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
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#715A5A]/10 text-[#715A5A]">
                      {p.status}
                    </span>
                    <span className="text-[10px] font-semibold text-[#44444E]">
                      {Math.round(Number(p.completion_percentage) || 0)}% complete
                    </span>
                  </div>

                  <div className="mt-3 max-h-36 overflow-y-auto space-y-1.5 pr-1">
                    {rows.length ? (
                      rows.map(({ uid, info, user }) => (
                        <div key={uid} className="flex items-center gap-2 p-1.5 rounded-lg bg-[#D3DAD9]/20">
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); navigate('team', uid); }}
                            title={`Open ${user.full_name}'s profile`}
                            className="shrink-0"
                          >
                            <Avatar user={user} size={26} className="hover:ring-2 hover:ring-[#715A5A]/40" />
                          </button>
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); navigate('team', uid); }}
                              className="block text-left text-[11px] font-bold text-[#37353E] truncate hover:text-[#715A5A] hover:underline"
                            >
                              {user.full_name}
                            </button>
                            <p className="text-[10px] text-[#44444E] truncate">
                              {info.project_role || user.role_name}
                            </p>
                          </div>
                          <span
                            title={`Live status: ${user.availability || 'Unknown'}`}
                            className={`w-2 h-2 rounded-full shrink-0 ${AVAIL_DOT[user.availability] || 'bg-slate-400'}`}
                          />
                        </div>
                      ))
                    ) : (
                      <p className="text-[11px] text-[#44444E]">No members assigned yet.</p>
                    )}
                  </div>

                  <div className="mt-3 pt-2.5 border-t border-[#D3DAD9]/70 flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-[#44444E]">
                      {rows.length} member{rows.length === 1 ? '' : 's'}
                    </span>
                    <span className="font-bold text-[#715A5A] inline-flex items-center gap-1">
                      Overall progress
                      <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Expanded Overall Task Management & Progress View (item 3) */}
      {expandedId && (() => {
        const project = cardData.projects.find((x) => x.id === expandedId);
        if (!project) return null;
        const mem = membersByProject.get(expandedId) || new Map();
        const rows = [...mem.entries()]
          .map(([uid, info]) => ({ uid, info, user: rosterById.get(uid) }))
          .filter((x) => x.user);
        const total = expandedTasks.length;
        const done = expandedTasks.filter((t) => t.status === 'Completed').length;
        const pending = total - done;
        const pct = total ? Math.round((done / total) * 100) : 0;
        const maxWork = Math.max(1, ...rows.map((r) => r.info.workload));
        return (
          <section className="bg-white rounded-2xl border border-[#715A5A]/40 shadow-sm p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[#37353E]">
                  Overall Task Management &amp; Progress View
                </h3>
                <p className="text-[11px] text-[#44444E] truncate">
                  {project.name} · <span className="font-mono">{project.project_code}</span> · {project.status}
                </p>
              </div>
              <button
                type="button"
                onClick={() => toggleProject(expandedId)}
                title="Collapse"
                className="p-1.5 rounded-lg hover:bg-[#D3DAD9]/50 text-[#44444E] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                ['Total tasks', loadingExpanded ? '—' : total, 'text-[#37353E]'],
                ['Completed', loadingExpanded ? '—' : done, 'text-emerald-600'],
                ['Pending', loadingExpanded ? '—' : pending, 'text-amber-600'],
                ['Completion', loadingExpanded ? '—' : `${pct}%`, 'text-[#715A5A]'],
              ].map(([label, value, cls]) => (
                <div key={label} className="rounded-xl border border-[#37353E]/12 bg-[#D3DAD9]/15 p-3">
                  <p className="text-[10px] font-semibold text-[#44444E]">{label}</p>
                  <p className={`text-lg font-bold mt-0.5 ${cls}`}>{value}</p>
                </div>
              ))}
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="font-semibold text-[#44444E]">Completion</span>
                <strong className="text-[#37353E]">{pct}%</strong>
              </div>
              <ProgressBar pct={pct} color={pct >= 100 ? '#10b981' : '#715A5A'} h="h-2" />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">
                  Workload distribution
                </p>
                {rows.length ? (
                  rows.map(({ uid, info, user }) => (
                    <div key={uid} className="flex items-center gap-2.5 p-2 rounded-xl border border-[#37353E]/10 bg-[#D3DAD9]/15">
                      <button
                        type="button"
                        onClick={() => navigate('team', uid)}
                        title={`Open ${user.full_name}'s profile`}
                        className="shrink-0"
                      >
                        <Avatar user={user} size={26} className="hover:ring-2 hover:ring-[#715A5A]/40" />
                      </button>
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => navigate('team', uid)}
                          className="block text-left text-[11px] font-bold text-[#37353E] truncate hover:text-[#715A5A] hover:underline"
                        >
                          {user.full_name}
                        </button>
                        <p className="text-[10px] text-[#44444E] truncate">
                          {info.project_role || user.role_name}
                        </p>
                      </div>
                      <div className="w-28 shrink-0">
                        <div className="flex justify-between text-[10px] mb-0.5">
                          <span className="text-[#44444E]">Load</span>
                          <strong className={info.workload > 100 ? 'text-rose-600' : 'text-[#37353E]'}>
                            {info.workload}%
                          </strong>
                        </div>
                        <ProgressBar
                          pct={Math.min(100, (info.workload / maxWork) * 100)}
                          color={info.workload > 100 ? '#e11d48' : '#715A5A'}
                          h="h-1.5"
                        />
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-[11px] text-[#44444E]">
                    No allocations recorded for this project.
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">
                  Tasks ({expandedTasks.length})
                </p>
                {loadingExpanded ? (
                  <p className="flex items-center gap-2 text-xs text-[#44444E]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading tasks…
                  </p>
                ) : expandedTasks.length ? (
                  <ul className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                    {expandedTasks.map((t) => (
                      <li key={t.id}>
                        <button
                          type="button"
                          onClick={() => navigate('task', t.id)}
                          title={`Open ${t.task_code}`}
                          className="w-full flex items-center justify-between gap-2 p-2.5 rounded-xl border border-[#37353E]/12 hover:border-[#715A5A]/40 hover:bg-[#715A5A]/5 text-left"
                        >
                          <div className="min-w-0">
                            <p className="text-[11px] font-bold text-[#37353E] truncate">{t.title}</p>
                            <p className="text-[10px] text-[#44444E] font-mono truncate">
                              {t.task_code}{t.assignee_name ? ` · ${t.assignee_name}` : ''}
                            </p>
                          </div>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${TASK_TONE[t.status] || 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                            {t.status}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[11px] text-[#44444E]">No tasks in this project yet.</p>
                )}
              </div>
            </div>
          </section>
        );
      })()}

      {/* KPI cards — derived from the live roster */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {[
          ['Total Members', members.length, 'text-[#37353E]'],
          ['Available', count('Available'), 'text-emerald-600'],
          ['Busy', count('Busy'), 'text-amber-600'],
          ['On Leave', count('On Leave'), 'text-rose-600'],
          ['Avg. Performance', `${avgPerf}%`, 'text-[#715A5A]'],
        ].map(([label, value, cls], i) => (
          <div
            key={label}
            className={`bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm ${i === 4 ? 'col-span-2 sm:col-span-1' : ''}`}
          >
            <p className="text-[11px] font-semibold text-[#44444E]">{label}</p>
            <p className={`text-2xl font-bold mt-1 ${cls}`}>{loading ? '—' : value}</p>
          </div>
        ))}
      </section>

      {/* My availability + attendance (internal roles) */}
      {isInternal && (
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <CalendarCheck2 className="w-4 h-4 text-[#715A5A]" /> My Day
            </h3>
            <p className="text-[11px] text-[#44444E]">
              {todayRow
                ? `Checked in ${todayRow.check_in_time ? new Date(todayRow.check_in_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}`
                  + (todayRow.check_out_time
                    ? ` · out ${new Date(todayRow.check_out_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                    : ' · not checked out yet')
                : 'No attendance recorded for today yet.'}
              {todayRow?.notes ? ` · ${todayRow.notes}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={myAvail}
              onChange={(e) => setAvailability(e.target.value)}
              title="My availability (PATCH /api/accounts/me/status/)"
              className={`rounded-full border px-3 py-1.5 text-xs font-bold bg-white text-[#37353E] ${AVAIL_TONE[myAvail] || 'border-[#37353E]/15'}`}
            >
              <option>Available</option><option>Busy</option><option>On Leave</option><option>In Meeting</option>
            </select>
            <button
              type="button"
              onClick={() => markAttendance('in')}
              disabled={dayBusy || !!todayRow?.check_in_time}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-[#715A5A] text-white hover:bg-[#5E4A4A] disabled:opacity-50"
              title={todayRow?.check_in_time ? 'Already checked in today' : 'Record check-in'}
            >
              {dayBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />} Check in
            </button>
            <button
              type="button"
              onClick={() => markAttendance('out')}
              disabled={dayBusy || !todayRow?.check_in_time || !!todayRow?.check_out_time}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-white border border-[#37353E]/20 text-[#37353E] hover:bg-[#D3DAD9]/40 disabled:opacity-50"
              title={todayRow?.check_out_time ? 'Already checked out today' : 'Record check-out'}
            >
              <LogOut className="w-3.5 h-3.5" /> Check out
            </button>
          </div>
        </section>
      )}

      {/* Live allocations for the active project (Project Switcher aware) */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
            <Users className="w-4 h-4 text-[#715A5A]" />
            <span>Resource Allocations{activeProject ? ` · ${activeProject.project_code}` : ' · All Projects'}</span>
          </h3>
          <div className="flex items-center gap-2 text-[11px] font-semibold text-[#44444E]">
            <span className="bg-[#D3DAD9]/50 px-2 py-0.5 rounded-full">{allocs.length} rows</span>
            <span className="bg-[#D3DAD9]/50 px-2 py-0.5 rounded-full">Avg {avgWorkload}%</span>
            {overAllocated.length > 0 && (
              <span className="bg-amber-50 text-amber-700 border border-amber-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" /> {overAllocated.length} over 100%
              </span>
            )}
          </div>
        </div>

        {loadingAllocs ? (
          <p className="flex items-center gap-2 text-xs text-[#44444E] py-3">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading allocations…
          </p>
        ) : allocs.length ? (
          <div className="space-y-2.5">
            {allocs.map((a) => {
              const pct = Number(a.workload_pct || 0);
              const over = pct > 100;
              return (
                <div key={a.id} className="flex flex-col sm:flex-row sm:items-center gap-2.5 p-3 rounded-xl border border-[#37353E]/12 bg-[#D3DAD9]/15">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-[#37353E] truncate">
                      {a.user_id ? (
                        <button
                          type="button"
                          onClick={() => navigate('team', a.user_id)}
                          title={`Open ${a.user_name} in Team Details`}
                          className="hover:text-[#715A5A] hover:underline"
                        >
                          {a.user_name}
                        </button>
                      ) : (a.user_name)}
                    </p>
                    <p className="text-[11px] text-[#44444E] truncate">
                      {a.project_role} · {a.department_name || 'No dept'} ·{' '}
                      {a.project_id ? (
                        <button
                          type="button"
                          onClick={() => { setActiveProject(a.project_id); navigate('project'); }}
                          title={`Open ${a.project_code} in Project Details`}
                          className="hover:text-[#715A5A] hover:underline font-semibold"
                        >
                          {a.project_code}
                        </button>
                      ) : (a.project_code)}
                    </p>
                  </div>
                  <div className="w-full sm:w-44 shrink-0">
                    <div className="flex justify-between text-[11px] mb-1">
                      <span className="text-[#44444E]">Workload</span>
                      <strong className={over ? 'text-rose-600' : 'text-[#37353E]'}>
                        {pct}%{over ? ' ⚠' : ''}
                      </strong>
                    </div>
                    <ProgressBar pct={Math.min(100, pct)} color={over ? '#e11d48' : '#715A5A'} h="h-1.5" />
                  </div>
                  <span className="text-[10px] font-semibold text-[#44444E] shrink-0 sm:w-36 sm:text-right">
                    {a.allocated_from} → {a.allocated_to}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
            No allocations in this scope{role === 'Client' ? ' — the Team module is not available for clients.' : ' — they appear once a project has assigned resources.'}
          </p>
        )}
      </section>

      {/* Toolbar */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row gap-2.5 flex-1">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#44444E] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, ID, role, designation, email..."
              className="w-full rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 pl-8 pr-3.5 py-2 text-xs text-[#37353E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
            />
          </div>
          <select
            value={dept} onChange={(e) => setDept(e.target.value)}
            className="rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 px-3 py-2 text-xs font-semibold text-[#37353E]"
          >
            <option value="All">All Departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.name}>{d.name}</option>
            ))}
          </select>
          <span
            title={`${role} access to Team Details`}
            className={`inline-flex items-center gap-1.5 self-start px-3 py-2 rounded-xl border text-xs font-bold ${accessTone(level)}`}
          >
            Access: {level}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
          <div className="flex items-center gap-1">
            {AVAIL_PILLS.map((a) => (
              <button
                key={a} type="button" onClick={() => setAvail(a)}
                className={`px-2.5 py-1.5 rounded-lg text-xs ${
                  avail === a ? 'font-bold bg-[#37353E] text-white' : 'font-semibold bg-[#D3DAD9]/50 text-[#37353E]'
                }`}
              >
                {a}
              </button>
            ))}
          </div>
          <div className="inline-flex p-0.5 rounded-xl bg-[#D3DAD9]/60">
            {['card', 'table'].map((v) => (
              <button
                key={v} type="button" onClick={() => setView(v)}
                className={`px-2.5 py-1 rounded-lg text-xs ${
                  view === v ? 'font-bold bg-[#37353E] text-white' : 'font-semibold text-[#44444E]'
                }`}
              >
                {v === 'card' ? 'Cards' : 'Table'}
              </button>
            ))}
          </div>
        </div>
      </section>

      {loadingUsers ? (
        <p className="flex items-center gap-2 text-xs text-[#44444E] py-4">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading team…
        </p>
      ) : !members.length ? (
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-8 text-center text-xs text-[#44444E]">
          No team members found.
        </div>
      ) : (
        <>
          {/* Card grid */}
          {view === 'card' && (
            <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filtered.map((m) => {
                const workload = workloadByName.get(m.full_name) || 0;
                const perf = m.performance_pct || 0;
                return (
                  <article key={m.id} className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <button
                          type="button"
                          onClick={() => navigate('team', m.id)}
                          title={`Open ${m.full_name}'s profile`}
                          className="shrink-0 rounded-full hover:ring-2 hover:ring-[#715A5A]/40 transition-all"
                        >
                          <Avatar user={m} size={40} />
                        </button>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => navigate('team', m.id)}
                            title={`Open ${m.full_name}'s profile`}
                            className="text-sm font-bold text-[#37353E] truncate hover:text-[#715A5A] hover:underline block text-left"
                          >
                            {m.full_name}
                          </button>
                          <span className="font-mono text-[10px] font-bold bg-[#D3DAD9]/60 text-[#37353E] px-1.5 py-0.5 rounded">
                            {m.employee_code || '-'}
                          </span>
                        </div>
                      </div>
                      <select
                        value={m.availability}
                        onChange={(e) => updateAvail(m.id, e.target.value)}
                        disabled={!canManage || savingId === m.id}
                        title={canManage ? 'Change availability (saved to the server)' : `${level} access — view only`}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold bg-white text-[#37353E] disabled:cursor-not-allowed disabled:opacity-70 ${AVAIL_TONE[m.availability] || 'border-[#37353E]/15'}`}
                      >
                        <option>Available</option><option>Busy</option><option>On Leave</option><option>In Meeting</option>
                      </select>
                    </div>

                    <div className="text-xs text-[#44444E] space-y-1">
                      <p className="font-semibold text-[#37353E]">{m.designation || 'No designation'}</p>
                      <p>
                        {m.department_name || 'No department'} • {m.role_name || 'No role'} •{' '}
                        <strong>{m.tasks_assigned || 0} Assigned Tasks</strong>
                      </p>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div>
                        <div className="flex justify-between">
                          <span>Workload</span>
                          <strong>{workload}% · {workloadLabel(workload)}</strong>
                        </div>
                        <div className="mt-1"><ProgressBar pct={Math.min(100, workload)} color="#44444E" h="h-1.5" /></div>
                      </div>
                      <div>
                        <div className="flex justify-between">
                          <span>Performance</span>
                          <strong className="text-[#715A5A]">
                            {perf}% · {m.tasks_completed || 0}/{m.tasks_assigned || 0} tasks
                          </strong>
                        </div>
                        <div className="mt-1"><ProgressBar pct={perf} h="h-1.5" /></div>
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-[#D3DAD9]/70 flex items-center justify-between text-xs text-[#44444E]">
                      <span className="truncate">{m.email}</span>
                      <button
                        type="button" onClick={() => copyText(m.email, `Copied ${m.email}`, showToast)}
                        className="text-[#715A5A] font-bold hover:underline shrink-0 ml-2 inline-flex items-center gap-1"
                      >
                        <Copy className="w-3 h-3" /> Copy
                      </button>
                    </div>
                  </article>
                );
              })}
              {!filtered.length && (
                <div className="col-span-full bg-white rounded-2xl border border-[#37353E]/15 p-8 text-center text-xs text-[#44444E]">
                  No members match your filters.
                </div>
              )}
            </section>
          )}

          {/* Table view */}
          {view === 'table' && (
            <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[900px]">
                <thead>
                  <tr className="bg-[#37353E] text-white text-[11px] uppercase tracking-wider">
                    <th className="py-3 px-4">Employee</th>
                    <th className="py-3 px-3">ID</th>
                    <th className="py-3 px-3">Dept &amp; Role</th>
                    <th className="py-3 px-3 text-center">Tasks</th>
                    <th className="py-3 px-3">Workload</th>
                    <th className="py-3 px-3">Availability</th>
                    <th className="py-3 px-3">Performance</th>
                    <th className="py-3 px-4">Email</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
                  {filtered.map((m) => {
                    const workload = workloadByName.get(m.full_name) || 0;
                    const perf = m.performance_pct || 0;
                    return (
                      <tr key={m.id} className="hover:bg-[#D3DAD9]/20">
                        <td className="py-3 px-4 font-bold text-[#37353E]">
                          <button
                            type="button"
                            onClick={() => navigate('team', m.id)}
                            className="hover:text-[#715A5A] hover:underline text-left"
                            title={`Open ${m.full_name}'s profile`}
                          >
                            {m.full_name}
                          </button>
                          <div className="font-normal text-[11px] text-[#44444E]">{m.designation || '-'}</div>
                        </td>
                        <td className="py-3 px-3 font-mono font-semibold">{m.employee_code || '—'}</td>
                        <td className="py-3 px-3">
                          {m.department_name || '—'} <span className="text-[#44444E]">· {m.role_name || '—'}</span>
                        </td>
                        <td className="py-3 px-3 text-center font-bold">{m.tasks_assigned || 0}</td>
                        <td className="py-3 px-3">{workload}% ({workloadLabel(workload)})</td>
                        <td className="py-3 px-3">
                          <select
                            value={m.availability}
                            onChange={(e) => updateAvail(m.id, e.target.value)}
                            disabled={!canManage || savingId === m.id}
                            title={canManage ? 'Change availability (saved to the server)' : `${level} access — view only`}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold bg-white text-[#37353E] disabled:cursor-not-allowed disabled:opacity-70 ${AVAIL_TONE[m.availability] || 'border-[#37353E]/15'}`}
                          >
                            <option>Available</option><option>Busy</option><option>On Leave</option><option>In Meeting</option>
                          </select>
                        </td>
                        <td className="py-3 px-3 font-bold text-[#715A5A]">
                          {perf}% ({m.tasks_completed || 0}/{m.tasks_assigned || 0})
                        </td>
                        <td className="py-3 px-4">
                          <button
                            type="button" onClick={() => copyText(m.email, `Copied ${m.email}`, showToast)}
                            className="hover:underline"
                          >
                            {m.email}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </div>
  );
}

// =========================================================
// /team/:employeeId - one employee's profile.
// ID / department / designation / role / availability +
// attendance, their tasks (clickable -> /tasks/:taskId),
// workload % from live allocations and performance % from
// real task counts (never a hardcoded figure).
// =========================================================
const TASK_TONE = {
  'To Do': 'bg-slate-100 text-slate-700 border-slate-200',
  'In Progress': 'bg-blue-50 text-blue-700 border-blue-200',
  'In Review': 'bg-amber-50 text-amber-700 border-amber-200',
  Completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Blocked: 'bg-rose-50 text-rose-700 border-rose-200',
};

function EmployeeProfile({ employeeId }) {
  const { navigate, showToast, setActiveProject } = useApp();
  const [emp, setEmp] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [allocs, setAllocs] = useState([]);
  const [att, setAtt] = useState([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setMissing('');
    Promise.all([
      getRequest(`/users/${employeeId}/`),
      getRequest(`/tasks/?assignee=${employeeId}`).catch(() => []),
      getRequest(`/allocations/?user=${employeeId}`).catch(() => []),
      getRequest(`/attendance/?user=${employeeId}`).catch(() => []),
    ])
      .then(([u, t, a, h]) => {
        if (!alive) return;
        setEmp(u);
        setTasks(Array.isArray(t) ? t : t.results || []);
        setAllocs(Array.isArray(a) ? a : a.results || []);
        setAtt(Array.isArray(h) ? h : h.results || []);
      })
      .catch((err) => { if (alive) setMissing(err?.message || 'That employee could not be loaded.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [employeeId]);

  if (loading) {
    return (
      <p className="flex items-center gap-2 text-xs text-[#44444E] py-6">
        <Loader2 className="w-4 h-4 animate-spin text-[#715A5A]" /> Loading employee profile.
      </p>
    );
  }

  if (missing || !emp) {
    return (
      <div className="bg-white rounded-2xl border border-[#37353E]/15 p-8 text-center space-y-3">
        <AlertTriangle className="w-6 h-6 mx-auto text-amber-500" />
        <p className="text-sm font-bold text-[#37353E]">{missing || 'Employee not found.'}</p>
        <button
          type="button" onClick={() => navigate('team')}
          className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#37353E] text-white"
        >
          Back to Team
        </button>
      </div>
    );
  }

  // Stored metrics: accounts_user.workload_pct / performance_pct are kept in
  // sync server-side by signals — read them directly (allocation sum only as
  // a fallback if the API didn't return the stored column).
  const storedWorkload = Number(emp.workload_pct);
  const workload = Math.min(
    100,
    Number.isFinite(storedWorkload) && emp.workload_pct !== null && emp.workload_pct !== undefined
      ? storedWorkload
      : allocs.reduce((s, a) => s + Number(a.workload_pct || 0), 0),
  );
  const perf = emp.performance_pct || 0;
  const completed = emp.tasks_completed || 0;
  const assigned = emp.tasks_assigned || tasks.length;

  return (
    <div className="space-y-5">
      <button
        type="button" onClick={() => navigate('team')}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-[#715A5A] hover:underline"
      >
        <ChevronLeft className="w-4 h-4" /> Back to Team
      </button>

      {/* Identity */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <Avatar user={emp} size={56} className="ring-2 ring-[#D3DAD9]" />
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-[#37353E] truncate">{emp.full_name}</h2>
            <p className="text-xs text-[#44444E]">{emp.designation || 'No designation'}</p>
            <div className="flex flex-wrap items-center gap-1.5 mt-2 text-[11px]">
              <span className="px-2 py-0.5 rounded-full font-mono font-bold bg-[#D3DAD9]/60 text-[#37353E]">
                {emp.employee_code || '-'}
              </span>
              <span className="px-2 py-0.5 rounded-full font-semibold bg-[#715A5A]/10 text-[#715A5A]">
                {emp.role_name || emp.role}
              </span>
              <span className="px-2 py-0.5 rounded-full font-semibold bg-white border border-[#37353E]/15 text-[#44444E]">
                {emp.department_name || 'No department'}
              </span>
              <span className={`px-2 py-0.5 rounded-full font-bold border ${AVAIL_TONE[emp.availability] || 'border-[#37353E]/15 text-[#37353E]'}`}>
                {emp.availability || 'Unknown'}
              </span>
              <span className={`px-2 py-0.5 rounded-full font-bold ${emp.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                {emp.is_active ? 'Active' : 'Disabled'}
              </span>
            </div>
          </div>
        </div>
        <div className="text-right">
          <a href={`mailto:${emp.email}`} className="text-xs font-semibold text-[#715A5A] hover:underline break-all">
            {emp.email}
          </a>
          {emp.last_seen_at && (
            <p className="text-[11px] text-[#44444E] mt-1">
              Last seen {new Date(emp.last_seen_at).toLocaleString()}
            </p>
          )}
        </div>
      </section>

      {/* KPIs */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm">
          <p className="text-[11px] font-semibold text-[#44444E]">Assigned Tasks</p>
          <p className="text-2xl font-bold text-[#37353E] mt-1">{assigned}</p>
        </div>
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm">
          <p className="text-[11px] font-semibold text-[#44444E]">Completed</p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">{completed}</p>
        </div>
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm space-y-2">
          <div className="flex justify-between">
            <p className="text-[11px] font-semibold text-[#44444E]">Workload</p>
            <strong className="text-xs text-[#37353E]">{workload}% · {workloadLabel(workload)}</strong>
          </div>
          <ProgressBar pct={workload} color={workload > 100 ? '#e11d48' : '#44444E'} h="h-2" />
        </div>
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm space-y-2">
          <div className="flex justify-between">
            <p className="text-[11px] font-semibold text-[#44444E]">Performance</p>
            <strong className="text-xs text-[#715A5A]">{perf}% · {completed}/{assigned}</strong>
          </div>
          <ProgressBar pct={perf} h="h-2" />
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* Tasks (clickable) */}
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3">
          <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
            <ListTodo className="w-4 h-4 text-[#715A5A]" /> Tasks ({tasks.length})
          </h3>
          {tasks.length ? (
            <ul className="space-y-2">
              {tasks.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => navigate('task', t.id)}
                    className="w-full flex items-center justify-between gap-3 p-3 rounded-xl border border-[#37353E]/12 hover:border-[#715A5A]/40 hover:bg-[#715A5A]/5 text-left transition-all"
                    title="Open task details"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#37353E] truncate">{t.title}</p>
                      <p className="text-[10px] text-[#44444E] font-mono">{t.task_code} · {t.project_code}</p>
                    </div>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${TASK_TONE[t.status] || 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                      {t.status}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
              No tasks are assigned to this employee yet.
            </p>
          )}
        </section>

        {/* Attendance */}
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3">
          <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
            <CalendarCheck2 className="w-4 h-4 text-[#715A5A]" /> Attendance ({att.length})
          </h3>
          {att.length ? (
            <ul className="space-y-2 text-xs">
              {att.slice(0, 12).map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 p-2.5 rounded-xl border border-[#37353E]/12 bg-[#D3DAD9]/15">
                  <div>
                    <p className="font-bold text-[#37353E]">{r.date}</p>
                    <p className="text-[10px] text-[#44444E]">
                      In {r.check_in_time ? new Date(r.check_in_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
                      {' · '}Out {r.check_out_time ? new Date(r.check_out_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
                    </p>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                    r.status === 'Present' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : r.status === 'On Leave' ? 'bg-rose-50 text-rose-700 border-rose-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                    {r.status}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
              No attendance recorded yet - rows appear as this employee checks in.
            </p>
          )}
          {allocs.length > 0 && (
            <div className="pt-2 border-t border-[#D3DAD9]/70 space-y-1.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Allocations</p>
              {allocs.map((a) => (
                <div key={a.id} className="flex items-center justify-between text-[11px]">
                  <button
                    type="button"
                    onClick={() => { if (a.project_id) setActiveProject(a.project_id); navigate('project'); }}
                    title={a.project_code ? `Open ${a.project_code} in Project Details` : undefined}
                    className="text-[#37353E] font-semibold truncate hover:text-[#715A5A] hover:underline text-left"
                  >
                    {a.project_code} · {a.project_role}
                  </button>
                  <span className="text-[#44444E] shrink-0 ml-2">{a.workload_pct}% · {a.allocated_from} → {a.allocated_to}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
