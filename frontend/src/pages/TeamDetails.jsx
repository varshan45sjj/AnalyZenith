import { useEffect, useMemo, useState } from 'react';
import { Search, Copy, Users, AlertTriangle, Loader2 } from 'lucide-react';
import { useApp, ProgressBar, copyText } from '../ui';
import { workloadLabel } from '../data';
import { canManageTeam, accessLevel, accessTone } from '../access';
import { getRequest, patchRequest, ApiError } from '../api';

const AVAIL_PILLS = ['All', 'Available', 'Busy', 'On Leave'];
const AVAIL_TONE = {
  Available: 'text-emerald-600 bg-emerald-50 border-emerald-200',
  Busy: 'text-amber-600 bg-amber-50 border-amber-200',
  'On Leave': 'text-rose-600 bg-rose-50 border-rose-200',
};

const initials = (name = '') =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

export default function TeamDetails() {
  const { role, showToast, activeProject } = useApp();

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
    Promise.all([getRequest('/users/'), getRequest('/departments/')])
      .then(([users, depts]) => {
        if (!alive) return;
        setMembers(Array.isArray(users) ? users : users.results || []);
        setDepartments(Array.isArray(depts) ? depts : depts.results || []);
      })
      .catch(() => { if (alive) { setMembers([]); setDepartments([]); } })
      .finally(() => { if (alive) setLoadingUsers(false); });
    return () => { alive = false; };
  }, []);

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
                    <p className="text-xs font-bold text-[#37353E] truncate">{a.user_name}</p>
                    <p className="text-[11px] text-[#44444E] truncate">
                      {a.project_role} · {a.department_name || 'No dept'} · {a.project_code}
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
                        <div className="w-10 h-10 rounded-full bg-[#37353E] text-white text-xs font-bold flex items-center justify-center shrink-0">
                          {initials(m.full_name)}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-[#37353E] truncate">{m.full_name}</p>
                          <span className="font-mono text-[10px] font-bold bg-[#D3DAD9]/60 text-[#37353E] px-1.5 py-0.5 rounded">
                            {m.employee_code || '—'}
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
                        <option>Available</option><option>Busy</option><option>On Leave</option>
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
                          {m.full_name}
                          <div className="font-normal text-[11px] text-[#44444E]">{m.designation || '—'}</div>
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
                            <option>Available</option><option>Busy</option><option>On Leave</option>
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
