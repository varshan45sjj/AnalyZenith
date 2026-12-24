import { useEffect, useMemo, useState } from 'react';
import { useApp, ProgressBar } from '../ui';
import { fmtUSD } from '../data';
import { canLogExpense, canRequestFunds, canApproveFunds, accessLevel, accessTone } from '../access';
import { getRequest, postRequest, ApiError } from '../api';
import { useLiveSync } from '../realtime';

const HIST_PILLS = ['All', 'Budget Created', 'Budget Approved', 'Expense Logged', 'Extra Funds Requested', 'Extra Funds Approved', 'Extra Funds Rejected'];
const EMPTY = 'text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4';

// Exact finance_costhistory timestamps (DATETIME(6)) + the actor's name.
const fmtStamp = (iso) => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
  });
};

export default function BudgetDetails({ openBudgetModal }) {
  const { role, showToast, activeProject, navigate, setActiveProject } = useApp();

  // Row click-throughs: project → Project Details, person → Team Details.
  const openProject = (id) => { if (id) setActiveProject(id); navigate('project'); };
  const [histFilter, setHistFilter] = useState('All');
  const [busyId, setBusyId] = useState(null);

  // ---- live finance data for the active project scope ---------------------
  const [budgets, setBudgets] = useState([]);
  const [reqs, setReqs] = useState([]);
  const [costs, setCosts] = useState([]);
  const [loading, setLoading] = useState(true);
  // Every budget in the caller's scope (unfiltered) — drives the project
  // cards above the breakdown (item 3) even while a single project is scoped.
  const [cardBudgets, setCardBudgets] = useState([]);

  const scopeQuery = activeProject?.id ? `?project=${activeProject.id}` : '';

  const loadCards = () =>
    getRequest('/budgets/')
      .then((b) => setCardBudgets(Array.isArray(b) ? b : b.results || []))
      .catch(() => { /* keep the last card strip */ });

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([
      getRequest(`/budgets/${scopeQuery}`),
      getRequest(`/extra-funds/${scopeQuery}`),
      getRequest(`/cost-history/${scopeQuery}`).catch(() => []),
    ])
      .then(([b, r, h]) => {
        if (!alive) return;
        setBudgets(Array.isArray(b) ? b : b.results || []);
        setReqs(Array.isArray(r) ? r : r.results || []);
        setCosts(Array.isArray(h) ? h : h.results || []);
      })
      .catch(() => { if (alive) { setBudgets([]); setReqs([]); setCosts([]); } })
      .finally(() => { if (alive) setLoading(false); });
    if (alive) loadCards();
    return () => { alive = false; };
  }, [scopeQuery]);

  // The Log Expense / Request Extra Funds modal writes through the API and
  // announces the change here so this page shows the new rows immediately.
  useEffect(() => {
    const onChange = () => load();
    window.addEventListener('az-budget-changed', onChange);
    return () => window.removeEventListener('az-budget-changed', onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeQuery]);

  // Re-fetch after a write (approve/reject).
  const load = () => {
    Promise.all([
      getRequest(`/budgets/${scopeQuery}`),
      getRequest(`/extra-funds/${scopeQuery}`),
      getRequest(`/cost-history/${scopeQuery}`).catch(() => []),
    ])
      .then(([b, r, h]) => {
        setBudgets(Array.isArray(b) ? b : b.results || []);
        setReqs(Array.isArray(r) ? r : r.results || []);
        setCosts(Array.isArray(h) ? h : h.results || []);
      })
      .catch(() => { setBudgets([]); setReqs([]); setCosts([]); });
    loadCards();
  };

  // Real-time (item 7): budget/expense/project changes made elsewhere
  // (another session, a modal write) silently refresh this page.
  useLiveSync(['budget', 'expense', 'cost_history', 'extra_funds_request', 'project'], load);

  const mayExpense = canLogExpense(role);     // Admin / Manager
  const mayRequest = canRequestFunds(role);   // + Department Head
  const mayApprove = canApproveFunds(role);   // Admin / Manager
  // Post-creation baseline budget (backend: Admin / Manager / Department Head).
  const mayAddBudget = ['Admin', 'Manager', 'Department Head'].includes(role);
  const level = accessLevel('budget', role);

  const hasBudget = budgets.length > 0;

  // ---- derived, all from API rows ----------------------------------------
  const total = budgets.reduce((s, b) => s + Number(b.total_amount || 0), 0);
  const spent = budgets.reduce((s, b) => s + Number(b.spent_amount || 0), 0);
  const rem = total - spent;
  const util = total ? (spent / total) * 100 : 0;

  const allExpenses = useMemo(
    () => budgets.flatMap((b) => (b.expenses || []).map((e) => ({ ...e, project_code: b.project_code }))),
    [budgets],
  );

  // Cost breakdown grouped by the real Expense.Category enum
  const cats = useMemo(() => {
    const map = new Map();
    allExpenses.forEach((e) => map.set(e.category, (map.get(e.category) || 0) + Number(e.amount || 0)));
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [allExpenses]);

  // Department allocations summed across every budget in scope
  const depts = useMemo(() => {
    const map = new Map();
    budgets.forEach((b) => (b.allocations || []).forEach((a) => {
      const cur = map.get(a.department_name) || { name: a.department_name, alloc: 0, spent: 0 };
      cur.alloc += Number(a.allocated_amount || 0);
      cur.spent += Number(a.spent_amount || 0);
      map.set(a.department_name, cur);
    }));
    return [...map.values()];
  }, [budgets]);

  const rows = histFilter === 'All' ? costs : costs.filter((x) => x.event_type === histFilter);

  const resolveReq = async (id, decision) => {
    setBusyId(id);
    try {
      await postRequest(`/extra-funds/${id}/${decision === 'Approved' ? 'approve' : 'reject'}/`, {});
      showToast(`Request ${decision.toLowerCase()}`);
      load();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not update the request');
    } finally {
      setBusyId(null);
    }
  };

  // ---- add a baseline budget after project creation ----------------------
  const [addBudgetOpen, setAddBudgetOpen] = useState(false);
  const [budgetTotal, setBudgetTotal] = useState('');
  const [budgetCont, setBudgetCont] = useState('');
  const [budgetSaving, setBudgetSaving] = useState(false);
  // With no single active project (e.g. Admin on "All Projects"), the form
  // needs an explicit target — loaded from the same Project Switcher scope.
  const [pickProjects, setPickProjects] = useState([]);
  const [pickProjectId, setPickProjectId] = useState('');

  useEffect(() => {
    if (!addBudgetOpen || activeProject?.id) { setPickProjects([]); setPickProjectId(''); return; }
    let alive = true;
    getRequest('/my-projects/')
      .then((j) => {
        if (!alive) return;
        setPickProjects((j && j.projects) || []);
      })
      .catch(() => { if (alive) setPickProjects([]); });
    return () => { alive = false; };
  }, [addBudgetOpen, activeProject?.id]);

  // One budget per project (backend 400 on duplicates) — only offer projects
  // that don't already have one in the current scope.
  const pickable = useMemo(() => {
    const withBudget = new Set(budgets.map((b) => b.project_code));
    return pickProjects.filter((p) => !withBudget.has(p.project_code));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickProjects, budgets]);

  // Keep the selection valid as data arrives (or a budget is added).
  useEffect(() => {
    if (activeProject?.id || !addBudgetOpen) return;
    if (!pickable.some((p) => p.id === pickProjectId)) {
      setPickProjectId(pickable.length ? pickable[0].id : '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickable, activeProject?.id, addBudgetOpen]);

  const targetProjectId = activeProject?.id || pickProjectId;

  const addBudget = async () => {
    if (!targetProjectId || !(Number(budgetTotal) > 0)) return;
    setBudgetSaving(true);
    try {
      await postRequest(`/projects/${targetProjectId}/budget/`, {
        total_amount: Number(budgetTotal).toFixed(2),
        contingency_amount: Number(budgetCont || 0).toFixed(2),
        currency: 'INR',
      });
      setAddBudgetOpen(false); setBudgetTotal(''); setBudgetCont('');
      showToast('Baseline budget added.', 'success');
      load();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not add the budget', 'error');
    } finally { setBudgetSaving(false); }
  };

  const primaryBudgetId = budgets.length === 1 ? budgets[0].id : null;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#37353E] flex items-center gap-2">
            Budget &amp; Cost Details
            {activeProject && (
              <span className="font-mono text-[11px] font-bold bg-[#715A5A] text-white px-2 py-0.5 rounded-md">
                {activeProject.project_code}
              </span>
            )}
          </h2>
          <p className="text-xs text-[#44444E]">
            {activeProject
              ? `Baseline budget, department allocations, extra fund requests, and cost history for ${activeProject.name}.`
              : 'Baseline budget, department allocations, extra fund requests, and cost history across your scope.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            title={`${role} access to Budget Details`}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold ${accessTone(level)}`}
          >
            Access: {level}
          </span>
          {mayRequest && (
            <button
              type="button"
              onClick={() => openBudgetModal('request', primaryBudgetId)}
              disabled={!hasBudget}
              title={hasBudget ? 'Request additional funding' : 'No budget in scope yet'}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-[#37353E] border border-[#37353E]/15 hover:bg-slate-50 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
            >
              + Request Extra Funds
            </button>
          )}
          {mayExpense && (
            <button
              type="button"
              onClick={() => openBudgetModal('expense', primaryBudgetId)}
              disabled={!hasBudget}
              title={hasBudget ? 'Log an expense against this budget' : 'No budget in scope yet'}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
            >
              + Log Expense
            </button>
          )}
          {mayAddBudget && !(activeProject && hasBudget) && (
            <button
              type="button"
              onClick={() => setAddBudgetOpen((v) => !v)}
              title="Add a baseline budget for this project (Admin / Manager / Department Head)"
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#37353E] text-white hover:bg-[#2C2A33] shadow-xs"
            >
              {addBudgetOpen ? 'Close' : '+ Add Budget'}
            </button>
          )}
          {!mayRequest && !mayExpense && (
            <span className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#D3DAD9]/50 text-[#44444E]">
              {level === 'Summary' ? 'Summary view — reporting only' : `${level} access`}
            </span>
          )}
        </div>
      </div>

      {addBudgetOpen && (
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm space-y-2.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">
            Add baseline budget — {activeProject?.project_code || pickable.find((p) => p.id === pickProjectId)?.project_code || 'select a project'}
          </p>
          <div className={`grid grid-cols-1 gap-2 ${activeProject?.id ? 'sm:grid-cols-3' : 'sm:grid-cols-4'}`}>
            {!activeProject?.id && (
              <select
                value={pickProjectId}
                onChange={(e) => setPickProjectId(e.target.value)}
                title="Project that receives this budget"
                className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
              >
                {pickable.map((p) => (
                  <option key={p.id} value={p.id}>{p.project_code} · {p.name}</option>
                ))}
                {!pickable.length && <option value="">Every project in scope already has a budget</option>}
              </select>
            )}
            <input
              type="number" min="0" step="0.01" value={budgetTotal}
              onChange={(e) => setBudgetTotal(e.target.value)}
              placeholder="Total amount (₹ INR)"
              className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
            />
            <input
              type="number" min="0" step="0.01" value={budgetCont}
              onChange={(e) => setBudgetCont(e.target.value)}
              placeholder="Contingency (₹ INR)"
              className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
            />
            <button
              type="button" onClick={addBudget}
              disabled={budgetSaving || !targetProjectId || !(Number(budgetTotal) > 0)}
              className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-50"
            >
              {budgetSaving ? 'Saving…' : 'Save budget (₹ INR)'}
            </button>
          </div>
          <p className="text-[10px] text-[#44444E]">
            Recorded in cost history as “Budget Created” with your account and timestamp.
          </p>
        </div>
      )}

      {/* Item 3 — project budget cards; click loads that project's breakdown */}
      {!loading && cardBudgets.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">
              Project budgets
              <span className="ml-2 font-semibold normal-case tracking-normal text-[#44444E]/70">
                {activeProject ? `· ${activeProject.name} selected` : '· click a card to load its breakdown'}
              </span>
            </h3>
            {activeProject && (
              <button
                type="button"
                onClick={() => setActiveProject('all')}
                title="Show the breakdown across all projects in scope"
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#37353E] text-white hover:bg-[#2C2A33]"
              >
                ← All projects
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {cardBudgets.map((b) => {
              const t = Number(b.total_amount || 0);
              const s = Number(b.spent_amount || 0);
              const r = t - s;
              const u = t ? (s / t) * 100 : 0;
              const active = !!activeProject && activeProject.project_code === b.project_code;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => b.project_id && setActiveProject(b.project_id)}
                  title={`Load the ${b.project_code} budget breakdown`}
                  className={`text-left bg-white rounded-2xl border p-4 shadow-sm transition-all ${
                    active
                      ? 'border-[#715A5A] ring-2 ring-[#715A5A]/25'
                      : 'border-[#37353E]/15 hover:border-[#715A5A]/50 hover:shadow-md'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-bold text-[#37353E] truncate">{b.project_name}</p>
                    <span className="font-mono text-[10px] font-bold bg-[#D3DAD9] text-[#37353E] px-1.5 py-0.5 rounded shrink-0">
                      {b.project_code}
                    </span>
                  </div>
                  <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center">
                    <div>
                      <p className="text-[10px] text-[#44444E]">Budget</p>
                      <p className="text-xs font-bold text-[#37353E]">{fmtUSD(t)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-[#44444E]">Spent</p>
                      <p className="text-xs font-bold text-[#715A5A]">{fmtUSD(s)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-[#44444E]">Remaining</p>
                      <p className={`text-xs font-bold ${r < 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                        {fmtUSD(r)}
                      </p>
                    </div>
                  </div>
                  <div className="mt-2.5 flex items-center gap-2">
                    <ProgressBar
                      pct={u}
                      color={u > 90 ? '#e11d48' : u > 75 ? '#d97706' : '#715A5A'}
                      h="h-1.5"
                    />
                    <span className="text-[10px] font-bold text-[#44444E] w-9 text-right">
                      {u.toFixed(0)}%
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {!hasBudget && !loading && (
        <p className={EMPTY}>
          No budget has been created for this scope yet —{mayAddBudget
            ? ' use “+ Add Budget” above to record the baseline now, or set it in step 3 of the project wizard.'
            : ' an Admin, Manager or Department Head sets the baseline budget.'}
        </p>
      )}

      {/* KPI cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm">
          <p className="text-xs font-medium text-[#44444E]">Initial Approved Budget</p>
          <p className="text-2xl font-bold text-[#37353E] mt-1">{loading ? '—' : fmtUSD(total)}</p>
          <p className="text-[11px] text-[#44444E] mt-1">
            {loading ? 'Loading…' : `${budgets.length} budget${budgets.length === 1 ? '' : 's'} in scope`}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm">
          <p className="text-xs font-medium text-[#44444E]">Actual Spending</p>
          <p className="text-2xl font-bold text-[#37353E] mt-1">{loading ? '—' : fmtUSD(spent)}</p>
          <p className="text-[11px] text-[#44444E] mt-1">
            {loading ? 'Loading…' : `Across ${cats.length} cost categor${cats.length === 1 ? 'y' : 'ies'}`}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm">
          <p className="text-xs font-medium text-[#44444E]">Remaining Budget</p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">{loading ? '—' : fmtUSD(rem)}</p>
          <p className="text-[11px] text-[#44444E] mt-1">Available runway</p>
        </div>
        <div className="bg-white rounded-2xl border border-[#37353E]/15 p-4 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-[#44444E]">Budget Utilization</p>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                util > 90 ? 'bg-rose-50 text-rose-700' : util > 75 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'
              }`}
            >
              {!hasBudget ? '—' : util > 90 ? 'Critical' : util > 75 ? 'Watch' : 'Healthy'}
            </span>
          </div>
          <p className="text-2xl font-bold text-[#715A5A]">{loading ? '—' : `${util.toFixed(1)}%`}</p>
          <ProgressBar pct={hasBudget ? util : 0} h="h-2" />
        </div>
      </section>

      {/* Row 1: cost breakdown + dept allocations */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-5 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
          <h3 className="text-sm font-bold text-[#37353E]">Cost Breakdown</h3>
          {loading ? (
            <p className="text-xs text-[#44444E]">Loading…</p>
          ) : cats.length ? (
            <>
              <div className="w-full h-3 bg-[#D3DAD9] rounded-full overflow-hidden flex">
                {cats.map(([name, value], i) => (
                  <div
                    key={name}
                    className="h-full"
                    style={{
                      width: `${(value / (spent || 1)) * 100}%`,
                      background: ['#37353E', '#715A5A', 'rgba(68,68,78,0.5)', 'rgba(113,90,90,0.35)'][i % 4],
                    }}
                  />
                ))}
              </div>
              <div className="space-y-2.5 text-xs">
                {cats.map(([name, value], i) => (
                  <div key={name} className="p-3 rounded-xl bg-[#D3DAD9]/25 flex justify-between items-center">
                    <span className="font-semibold text-[#37353E]">{name}</span>
                    <strong className={`text-sm ${i === 0 ? 'text-[#37353E]' : i === 1 ? 'text-[#715A5A]' : 'text-[#44444E]'}`}>
                      {fmtUSD(value)}
                    </strong>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className={EMPTY}>No expenses logged yet — use “+ Log Expense” to record real spending.</p>
          )}
        </section>

        <section className="lg:col-span-7 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3.5">
          <h3 className="text-sm font-bold text-[#37353E]">Department Budget Allocation</h3>
          {loading ? (
            <p className="text-xs text-[#44444E]">Loading…</p>
          ) : depts.length ? (
            <div className="space-y-3">
              {depts.map((d) => {
                const p = d.alloc ? Math.round((d.spent / d.alloc) * 100) : 0;
                return (
                  <div key={d.name} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-bold text-[#37353E]">{d.name || 'Unassigned'}</span>
                      <span className="text-[#44444E]">
                        <strong>{fmtUSD(d.spent)}</strong> / {fmtUSD(d.alloc)} ({p}%)
                      </span>
                    </div>
                    <ProgressBar pct={p} color={p > 85 ? '#d97706' : '#715A5A'} h="h-2" />
                  </div>
                );
              })}
            </div>
          ) : (
            <p className={EMPTY}>No department allocations yet — they are added when the budget is split by department.</p>
          )}
        </section>
      </div>

      {/* Row 2: requests + history */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <section className="lg:col-span-5 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3.5">
          <h3 className="text-sm font-bold text-[#37353E]">Additional Fund Requests</h3>
          <div className="space-y-3">
            {loading ? (
              <p className="text-xs text-[#44444E]">Loading…</p>
            ) : reqs.length ? (
              reqs.map((r) => (
                <div key={r.id} className="p-3.5 rounded-xl border border-[#37353E]/12 bg-[#D3DAD9]/15 space-y-2 text-xs">
                  <div className="flex justify-between items-start gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-[#37353E]">{r.justification || 'No justification provided'}</p>
                      <p className="text-[11px] text-[#44444E] truncate">
                        {r.project_id ? (
                          <button
                            type="button"
                            onClick={() => openProject(r.project_id)}
                            title={`Open ${r.project_code} in Project Details`}
                            className="font-semibold text-[#715A5A] hover:underline"
                          >
                            {r.project_code}
                          </button>
                        ) : (r.project_code)}{' '}
                        • {r.department_name || 'No dept'} •{' '}
                        <strong>+{fmtUSD(Number(r.requested_amount))}</strong>
                      </p>
                      <p className="text-[10px] text-[#44444E]">
                        Requested by{' '}
                        {r.requested_by_id ? (
                          <button
                            type="button"
                            onClick={() => navigate('team', r.requested_by_id)}
                            title={`Open ${r.requested_by_name} in Team Details`}
                            className="font-semibold text-[#715A5A] hover:underline"
                          >
                            {r.requested_by_name}
                          </button>
                        ) : (r.requested_by_name)}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                        r.status === 'Approved'
                          ? 'bg-emerald-50 text-emerald-700'
                          : r.status === 'Rejected'
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                  {r.status === 'Pending' && mayApprove && (
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busyId === r.id}
                        onClick={() => resolveReq(r.id, 'Approved')}
                        className="flex-1 py-1.5 rounded-lg bg-[#715A5A] hover:bg-[#5E4A4A] text-white font-semibold disabled:opacity-60"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busyId === r.id}
                        onClick={() => resolveReq(r.id, 'Rejected')}
                        className="flex-1 py-1.5 rounded-lg bg-white border border-[#37353E]/15 text-[#37353E] font-semibold disabled:opacity-60"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                  {r.status === 'Pending' && !mayApprove && (
                    <p className="text-[10px] font-semibold text-[#44444E] pt-1">
                      Awaiting Manager approval · your access: {level}
                    </p>
                  )}
                </div>
              ))
            ) : (
              <p className={EMPTY}>No fund requests yet.</p>
            )}
          </div>
        </section>

        <section className="lg:col-span-7 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm overflow-hidden">
          <div className="p-5 pb-3 border-b border-[#D3DAD9]/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#37353E]">Cost History &amp; Approvals</h3>
            <div className="flex gap-1 flex-wrap">
              {HIST_PILLS.map((p) => (
                <button
                  key={p} type="button" onClick={() => setHistFilter(p)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] ${
                    histFilter === p ? 'font-bold bg-[#37353E] text-white' : 'font-semibold bg-[#D3DAD9]/50 text-[#37353E]'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[560px]">
              <thead>
                <tr className="bg-[#37353E] text-white text-[11px] uppercase tracking-wider">
                  <th className="py-2.5 px-4">Date &amp; Time</th>
                  <th className="py-2.5 px-3">Event</th>
                  <th className="py-2.5 px-3">By</th>
                  <th className="py-2.5 px-4 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D3DAD9]/70 text-xs">
                {rows.map((h) => (
                  <tr
                    key={h.id}
                    onClick={() => openProject(h.project)}
                    title={h.project_code ? `Open ${h.project_code} in Project Details` : undefined}
                    className={`hover:bg-[#D3DAD9]/20 ${h.project ? 'cursor-pointer' : ''}`}
                  >
                    <td className="py-2.5 px-4 text-[#44444E] whitespace-nowrap">
                      {fmtStamp(h.recorded_at)}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-[#37353E]">
                      {h.event_type}
                      <div className="font-normal text-[10px] text-[#44444E]">
                        {h.project_code}{h.notes ? ` · ${h.notes}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-[#44444E]">
                      {h.actor ? (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); navigate('team', h.actor); }}
                          title={`Open ${h.actor_name} in Team Details`}
                          className="hover:text-[#715A5A] hover:underline"
                        >
                          {h.actor_name}
                        </button>
                      ) : (h.actor_name || '—')}
                    </td>
                    <td className="py-2.5 px-4 text-right font-bold text-[#37353E]">
                      {h.event_type === 'Expense Logged' ? '−' : h.event_type === 'Extra Funds Approved' ? '+' : ''}
                      {fmtUSD(Number(h.amount || 0))}{' '}
                      <span className="text-[10px] font-semibold text-[#44444E]">{h.currency || 'INR'}</span>
                    </td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-[#44444E]">
                      {loading ? 'Loading…' : 'No cost-history entries yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
