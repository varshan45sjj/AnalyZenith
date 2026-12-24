import { useEffect, useMemo, useState } from 'react';
import {
  X, ChevronLeft, ChevronRight, CheckCircle2, FolderPlus, Users, Wallet,
  ListChecks, Plus, Trash2, AlertTriangle, Loader2, Paperclip,
} from 'lucide-react';
import { useApp } from './ui';
import { getRequest, postRequest, uploadRequest } from './api';

// =========================================================
// Create New Project wizard — Admin & Manager only.
// Step 1: basics (auto project_code on create)
// Step 2: departments + resource allocations (combined >100% warning)
// Step 3: optional budget / milestones / initial tasks (auto task_code)
// POST /api/projects/ (multipart/form-data — item 5: the wizard always
// sends FormData so requirement files can ride along) → { project, warnings[] }
// =========================================================

const STEPS = [
  { id: 1, label: 'Basics', icon: FolderPlus },
  { id: 2, label: 'Team & Departments', icon: Users },
  { id: 3, label: 'Budget & Work', icon: ListChecks },
];

const METHODOLOGIES = ['Agile', 'Scrum', 'Kanban', 'Waterfall', 'Lean', 'DevOps'];
const PRIORITIES = ['Low', 'Medium', 'High', 'Critical'];
const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

// Accepted requirement attachments (item 5) — mirrors the backend whitelist.
const REQ_ACCEPT = '.pdf,.doc,.docx,.txt,.rtf,.md,.csv,.xls,.xlsx,.ppt,.pptx,.odt';

const initBasics = () => ({
  name: '', description: '', objectives: '', methodology: 'Agile',
  client_id: '', manager_id: '',
  start_date: today(), target_end_date: plusDays(90),
});

const emptyAllocation = () => ({
  user_id: '', project_role: '', workload_pct: 25,
  allocated_from: today(), allocated_to: plusDays(90),
});

export default function ProjectWizard() {
  const { projectWizardOpen, closeProjectWizard, showToast, refreshProjects, user, role, navigate, setActiveProject } = useApp();

  const [step, setStep] = useState(1);
  const [basics, setBasics] = useState(initBasics);
  const [departmentIds, setDepartmentIds] = useState([]);
  const [allocations, setAllocations] = useState([emptyAllocation]);
  const [budget, setBudget] = useState({ enabled: false, total_amount: '', contingency_amount: '0', currency: 'INR' });
  const [milestones, setMilestones] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [users, setUsers] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [errors, setErrors] = useState([]);
  // Item 5 — requirement files attached to the new project (multipart).
  const [reqFiles, setReqFiles] = useState([]);
  const [reqError, setReqError] = useState('');

  // ---- inline "+ Add New Client" (creates accounts_user + client profile) ----
  const emptyClient = () => ({ full_name: '', company_name: '', email: '', contact_phone: '', password: '' });
  const [newClientOpen, setNewClientOpen] = useState(false);
  const [newClient, setNewClient] = useState(emptyClient);
  const [clientSaving, setClientSaving] = useState(false);

  // Load users + departments each time the wizard opens
  useEffect(() => {
    if (!projectWizardOpen) return;
    let alive = true;
    setFetching(true);
    setStep(1);
    setBasics(initBasics());
    setDepartmentIds([]);
    setAllocations([emptyAllocation()]);
    setBudget({ enabled: false, total_amount: '', contingency_amount: '0', currency: 'INR' });
    setMilestones([]);
    setTasks([]);
    setErrors([]);
    setReqFiles([]);
    setReqError('');
    setNewClientOpen(false);
    setNewClient(emptyClient());
    Promise.all([getRequest('/users/'), getRequest('/departments/')])
      .then(([u, d]) => {
        if (!alive) return;
        const ul = Array.isArray(u) ? u : u.results || [];
        const dl = Array.isArray(d) ? d : d.results || [];
        setUsers(ul);
        setDepartments(dl);
        // Preselect the signed-in user as manager when eligible
        setBasics((b) => ({
          ...b,
          manager_id: ul.some((x) => x.id === user?.id && ['Manager', 'Admin'].includes(x.role_name || x.role))
            ? user.id : '',
        }));
      })
      .catch(() => { if (alive) showToast('Could not load users/departments'); })
      .finally(() => { if (alive) setFetching(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectWizardOpen]);

  const roleOf = (u) => u.role_name || u.role;
  const clients = useMemo(() => users.filter((u) => roleOf(u) === 'Client'), [users]);
  const managers = useMemo(() => users.filter((u) => ['Manager', 'Admin'].includes(roleOf(u))), [users]);
  const internalUsers = useMemo(
    () => users.filter((u) => roleOf(u) !== 'Client'),
    [users]
  );
  const userName = (id) => users.find((u) => u.id === id)?.full_name || '-';

  // Create a Client account + profile inline, then select it for this project.
  const createClient = async () => {
    if (!newClient.full_name.trim() || !newClient.email.trim() ||
        !newClient.company_name.trim() || newClient.password.length < 8) {
      showToast('Fill name, company, email and a password of 8+ characters.');
      return;
    }
    setClientSaving(true);
    try {
      await postRequest('/clients/', {
        full_name: newClient.full_name.trim(),
        company_name: newClient.company_name.trim(),
        email: newClient.email.trim(),
        contact_phone: newClient.contact_phone.trim(),
        password: newClient.password,
      });
      const u = await getRequest('/users/');
      const ul = Array.isArray(u) ? u : u.results || [];
      setUsers(ul);
      const created = ul.find((x) => x.email?.toLowerCase() === newClient.email.trim().toLowerCase());
      if (created) setBasics((b) => ({ ...b, client_id: created.id }));
      setNewClient(emptyClient());
      setNewClientOpen(false);
      showToast('Client account created and selected.', 'success');
    } catch (err) {
      showToast(err?.message || 'Could not create the client account.', 'error');
    } finally { setClientSaving(false); }
  };

  // ---- Step validation ----------------------------------------------------
  const step1Ok = basics.name.trim() && basics.client_id && basics.manager_id &&
    basics.start_date && basics.target_end_date &&
    basics.target_end_date >= basics.start_date;

  const validAllocations = allocations.filter((a) => a.user_id && a.project_role.trim());

  // Combined-workload preview: existing + this wizard (client-side hint;
  // the backend re-validates and returns authoritative warnings).
  const workloadPreview = useMemo(() => {
    const totals = {};
    validAllocations.forEach((a) => {
      totals[a.user_id] = (totals[a.user_id] || 0) + Number(a.workload_pct || 0);
    });
    return Object.entries(totals).filter(([, v]) => v > 100);
  }, [allocations]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Payload ------------------------------------------------------------
  const buildPayload = () => {
    const payload = {
      name: basics.name.trim(),
      description: basics.description.trim(),
      objectives: basics.objectives.trim(),
      methodology: basics.methodology,
      client_id: basics.client_id,
      manager_id: basics.manager_id,
      start_date: basics.start_date,
      target_end_date: basics.target_end_date,
      department_ids: departmentIds,
      allocations: validAllocations.map((a) => ({
        user_id: a.user_id,
        project_role: a.project_role.trim(),
        workload_pct: Number(a.workload_pct),
        allocated_from: a.allocated_from,
        allocated_to: a.allocated_to,
      })),
    };
    if (budget.enabled && Number(budget.total_amount) > 0) {
      payload.budget = {
        total_amount: Number(budget.total_amount).toFixed(2),
        contingency_amount: Number(budget.contingency_amount || 0).toFixed(2),
        currency: budget.currency || 'INR',
      };
    }
    const ms = milestones.filter((m) => m.title.trim() && m.due_date);
    if (ms.length) payload.milestones = ms.map((m) => ({ title: m.title.trim(), due_date: m.due_date, description: m.description || '' }));
    const tk = tasks.filter((t) => t.title.trim());
    if (tk.length) {
      payload.tasks = tk.map((t) => ({
        title: t.title.trim(),
        description: '',
        priority: t.priority,
        due_date: t.due_date || null,
        assignee: t.assignee || null,
      }));
    }
    return payload;
  };

  // ---- item 5: requirement file attachments (PDF/DOCX/TXT/…) --------------
  const REQ_EXTS = REQ_ACCEPT.split(',');
  const addReqFiles = (fileList) => {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    let bad = '';
    const ok = [];
    incoming.forEach((f) => {
      const dot = (f.name || '').lastIndexOf('.');
      const ext = dot > 0 ? f.name.slice(dot).toLowerCase() : '';
      if (!REQ_EXTS.includes(ext)) { bad = `${f.name}: unsupported type — use PDF/DOCX/TXT….`; return; }
      if (f.size > 10 * 1024 * 1024) { bad = `${f.name}: larger than 10 MB.`; return; }
      ok.push(f);
    });
    setReqError(bad);
    if (!ok.length) return;
    setReqFiles((rows) => {
      const seen = new Set(rows.map((r) => `${r.name}|${r.size}`));
      return [...rows, ...ok.filter((f) => !seen.has(`${f.name}|${f.size}`))];
    });
  };
  const removeReqFile = (idx) => setReqFiles((rows) => rows.filter((_, i) => i !== idx));

  const submit = async () => {
    setLoading(true);
    setErrors([]);
    try {
      // multipart/form-data (item 5): nested JSON fields are serialised to
      // strings (the view decodes them), requirement files ride along as the
      // repeated `requirements_files` field.
      const fd = new FormData();
      Object.entries(buildPayload()).forEach(([k, v]) => {
        if (v === undefined || v === null) return;
        fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      });
      reqFiles.forEach((f) => fd.append('requirements_files', f));
      const res = await uploadRequest('/projects/', fd);
      const code = res.project?.project_code || 'Project';
      const warnings = res.warnings || [];
      await refreshProjects();
      closeProjectWizard();
      showToast(`${code} created successfully`);
      if (warnings.length) {
        // Surface backend warnings (e.g. combined workload >100%) after the toast
        setTimeout(() => showToast(warnings[0]), 2600);
      }
      // Land ON the project that was just created (scope is usually 'all',
      // which would otherwise show the overall project list).
      if (res.project?.id) setActiveProject(res.project.id);
      navigate('project');
    } catch (err) {
      const data = err?.data;
      if (data && typeof data === 'object') {
        const msgs = [];
        Object.entries(data).forEach(([k, v]) => {
          if (Array.isArray(v)) v.forEach((m) => msgs.push(`${k === 'non_field_errors' ? '' : k + ': '}${m}`));
          else if (typeof v === 'string') msgs.push(`${k}: ${v}`);
          else if (v && typeof v === 'object') {
            // nested: allocations=[{user_id:[...]}]
            Object.entries(v).forEach(([k2, v2]) => {
              (Array.isArray(v2) ? v2 : [v2]).forEach((m) => msgs.push(`${k}.${k2}: ${m}`));
            });
          }
        });
        setErrors(msgs.length ? msgs : ['Validation failed.']);
      } else {
        setErrors([err?.message || 'Request failed — is the server running?']);
      }
    } finally {
      setLoading(false);
    }
  };

  if (!projectWizardOpen) return null;

  const setBasicsField = (k, v) => setBasics((b) => ({ ...b, [k]: v }));
  const setAlloc = (i, k, v) => setAllocations((rows) => rows.map((r, idx) => (idx === i ? { ...r, [k]: v } : r)));
  const toggleDept = (id) =>
    setDepartmentIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  return (
    <div className="fixed inset-0 z-50 bg-[#37353E]/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6">
      <div className="bg-white rounded-2xl border border-[#37353E]/15 shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header + stepper */}
        <div className="px-5 py-3.5 bg-[#44444E] text-white flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold">Create New Project</h3>
            <p className="text-[11px] text-white/60">
              Step {step} of 3 · a project code is generated automatically on save
            </p>
          </div>
          <button type="button" onClick={closeProjectWizard} className="p-1.5 rounded-lg hover:bg-white/10" aria-label="Close wizard">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-4 pb-1 flex items-center gap-2">
          {STEPS.map((s, i) => {
            const Icon = s.icon;
            const done = step > s.id;
            const active = step === s.id;
            return (
              <div key={s.id} className="flex items-center gap-2 flex-1 min-w-0">
                <button
                  type="button"
                  onClick={() => { if (done) setStep(s.id); }}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all ${
                    active ? 'bg-[#715A5A] text-white'
                      : done ? 'bg-[#715A5A]/12 text-[#715A5A] cursor-pointer'
                      : 'bg-[#D3DAD9]/40 text-[#44444E]/60'
                  }`}
                >
                  {done ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Icon className="w-3.5 h-3.5" />}
                  <span className="truncate">{s.label}</span>
                </button>
                {i < STEPS.length - 1 && <div className="h-px flex-1 bg-[#37353E]/12" />}
              </div>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 text-xs">
          {fetching && (
            <div className="flex items-center justify-center gap-2 py-16 text-[#44444E] font-semibold">
              <Loader2 className="w-4 h-4 animate-spin text-[#715A5A]" /> Loading form data…
            </div>
          )}

          {!fetching && errors.length > 0 && (
            <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 space-y-1">
              <p className="font-bold flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" /> Could not create project</p>
              {errors.map((e, i) => <p key={i} className="text-[11px]">• {e}</p>)}
            </div>
          )}

          {!fetching && step === 1 && (
            <div className="space-y-3.5">
              <Field label="Project Name *" hint="Auto code: AZ-Proj-NNN-YYYYMMDD">
                <input
                  type="text" required placeholder="e.g., Customer Portal Revamp"
                  value={basics.name} onChange={(e) => setBasicsField('name', e.target.value)}
                  className={inputCls}
                />
              </Field>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Client *">
                  <select value={basics.client_id} onChange={(e) => setBasicsField('client_id', e.target.value)} className={inputCls}>
                    <option value="">Select client…</option>
                    {clients.map((c) => <option key={c.id} value={c.id}>{c.full_name} ({c.email})</option>)}
                  </select>
                  <button
                    type="button"
                    onClick={() => setNewClientOpen((v) => !v)}
                    className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-bold text-[#715A5A] hover:underline"
                  >
                    <Plus className="w-3.5 h-3.5" /> {newClientOpen ? 'Cancel' : 'Add New Client'}
                  </button>
                  {newClientOpen && (
                    <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 p-3">
                      <input placeholder="Full Name *" value={newClient.full_name}
                        onChange={(e) => setNewClient((c) => ({ ...c, full_name: e.target.value }))} className={inputCls} />
                      <input placeholder="Company *" value={newClient.company_name}
                        onChange={(e) => setNewClient((c) => ({ ...c, company_name: e.target.value }))} className={inputCls} />
                      <input type="email" placeholder="Email *" value={newClient.email}
                        onChange={(e) => setNewClient((c) => ({ ...c, email: e.target.value }))} className={inputCls} />
                      <input placeholder="Phone" value={newClient.contact_phone}
                        onChange={(e) => setNewClient((c) => ({ ...c, contact_phone: e.target.value }))} className={inputCls} />
                      <input type="password" placeholder="Password (8+ chars) *" value={newClient.password}
                        onChange={(e) => setNewClient((c) => ({ ...c, password: e.target.value }))} className={inputCls} />
                      <button type="button" onClick={createClient} disabled={clientSaving}
                        className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold bg-[#37353E] text-white hover:bg-[#2C2A33] disabled:opacity-50">
                        {clientSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                        Create client
                      </button>
                    </div>
                  )}
                </Field>
                <Field label="Project Manager *">
                  <select value={basics.manager_id} onChange={(e) => setBasicsField('manager_id', e.target.value)} className={inputCls}>
                    <option value="">Select manager…</option>
                    {managers.map((m) => <option key={m.id} value={m.id}>{m.full_name} ({m.role_name || m.role})</option>)}
                  </select>
                </Field>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="Methodology *">
                  <select value={basics.methodology} onChange={(e) => setBasicsField('methodology', e.target.value)} className={inputCls}>
                    {METHODOLOGIES.map((m) => <option key={m}>{m}</option>)}
                  </select>
                </Field>
                <Field label="Start Date *">
                  <input type="date" value={basics.start_date} onChange={(e) => setBasicsField('start_date', e.target.value)} className={inputCls} />
                </Field>
                <Field label="Target End Date *" hint={basics.target_end_date < basics.start_date ? 'Must be ≥ start date' : null} error={basics.target_end_date < basics.start_date}>
                  <input type="date" value={basics.target_end_date} onChange={(e) => setBasicsField('target_end_date', e.target.value)} className={inputCls} />
                </Field>
              </div>
              <Field label="Description">
                <textarea
                  rows={2} placeholder="What is this project about?"
                  value={basics.description} onChange={(e) => setBasicsField('description', e.target.value)}
                  className={inputCls}
                />
              </Field>
              <Field label="Objectives">
                <textarea
                  rows={2} placeholder="Key goals and success criteria"
                  value={basics.objectives} onChange={(e) => setBasicsField('objectives', e.target.value)}
                  className={inputCls}
                />
              </Field>
              {/* Item 5 — requirement document attachments */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#37353E]">
                  Requirements File Attachment
                  <span className="ml-1.5 text-[11px] font-normal text-[#44444E]">— optional</span>
                </p>
                <label
                  className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border border-dashed border-[#715A5A]/40 text-[#715A5A] hover:bg-[#715A5A]/5 cursor-pointer ${
                    loading ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  <Paperclip className="w-3.5 h-3.5" />
                  Attach requirement file{reqFiles.length ? 's' : ''}
                  <input
                    type="file" multiple accept={REQ_ACCEPT} className="hidden"
                    disabled={loading}
                    onChange={(e) => { addReqFiles(e.target.files); e.target.value = ''; }}
                  />
                </label>
                <p className="text-[11px] text-[#44444E]">
                  PDF, DOC/DOCX, TXT and other office docs · max 10 MB each · downloaded from Project Details.
                </p>
                {reqError && (
                  <p className="text-[11px] font-semibold text-rose-600">{reqError}</p>
                )}
                {reqFiles.length > 0 && (
                  <ul className="space-y-1.5">
                    {reqFiles.map((f, i) => (
                      <li key={`${f.name}|${f.size}`} className="flex items-center justify-between gap-2 text-xs border border-[#37353E]/12 rounded-xl px-3 py-2">
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold text-[#37353E] truncate">{f.name}</span>
                          <span className="text-[10px] text-[#44444E]">
                            {Math.max(1, Math.round(f.size / 1024))} KB
                          </span>
                        </span>
                        <button
                          type="button" onClick={() => removeReqFile(i)} disabled={loading}
                          className="text-[#44444E]/60 hover:text-rose-600 shrink-0"
                          title={`Remove ${f.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {!fetching && step === 2 && (
            <div className="space-y-4">
              <div>
                <p className="font-bold text-[#37353E] mb-1.5">Departments involved *</p>
                <p className="text-[11px] text-[#44444E] mb-2">Link departments to this project (ProjectDepartment M:N).</p>
                <div className="flex flex-wrap gap-2">
                  {departments.map((d) => {
                    const on = departmentIds.includes(d.id);
                    return (
                      <button
                        key={d.id} type="button" onClick={() => toggleDept(d.id)}
                        className={`px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all ${
                          on ? 'bg-[#715A5A] text-white border-[#715A5A]' : 'bg-white text-[#44444E] border-[#37353E]/15 hover:border-[#715A5A]'
                        }`}
                      >
                        {on ? '✓ ' : ''}{d.name} ({d.code})
                      </button>
                    );
                  })}
                  {!departments.length && <span className="text-[#44444E]">No departments found.</span>}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <p className="font-bold text-[#37353E]">Resource allocations</p>
                  <button
                    type="button" onClick={() => setAllocations((r) => [...r, emptyAllocation()])}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-[#715A5A] text-white hover:bg-[#5E4A4A]"
                  >
                    <Plus className="w-3 h-3" /> Add member
                  </button>
                </div>
                <p className="text-[11px] text-[#44444E] mb-2">
                  Each member gets a project role and workload %. Combined workload above 100% raises a warning.
                </p>

                <div className="space-y-2.5">
                  {allocations.map((a, i) => (
                    <div key={i} className="p-3 rounded-xl border border-[#37353E]/12 bg-[#D3DAD9]/15 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select value={a.user_id} onChange={(e) => setAlloc(i, 'user_id', e.target.value)} className={inputCls}>
                          <option value="">Select member…</option>
                          {internalUsers.map((u) => <option key={u.id} value={u.id}>{u.full_name} · {u.role_name || u.role}</option>)}
                        </select>
                        <input
                          type="text" placeholder="Project role (e.g., Backend Engineer)"
                          value={a.project_role} onChange={(e) => setAlloc(i, 'project_role', e.target.value)}
                          className={inputCls}
                        />
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
                        <Field label="Workload %">
                          <input
                            type="number" min={0} max={100} value={a.workload_pct}
                            onChange={(e) => setAlloc(i, 'workload_pct', e.target.value)}
                            className={inputCls}
                          />
                        </Field>
                        <Field label="From">
                          <input type="date" value={a.allocated_from} onChange={(e) => setAlloc(i, 'allocated_from', e.target.value)} className={inputCls} />
                        </Field>
                        <Field label="To">
                          <input type="date" value={a.allocated_to} onChange={(e) => setAlloc(i, 'allocated_to', e.target.value)} className={inputCls} />
                        </Field>
                        <button
                          type="button" onClick={() => setAllocations((rows) => rows.filter((_, idx) => idx !== i))}
                          disabled={allocations.length === 1}
                          className="p-2 rounded-lg border border-[#37353E]/15 text-rose-600 hover:bg-rose-50 disabled:opacity-35 justify-self-end"
                          title="Remove row"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {a.user_id && Number(a.workload_pct) > 100 && (
                        <p className="text-[11px] font-bold text-amber-700">Single allocation is {a.workload_pct}% — limit is 100%.</p>
                      )}
                    </div>
                  ))}
                </div>

                {workloadPreview.length > 0 && (
                  <div className="mt-2.5 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    <span>
                      {workloadPreview.map(([uid, pct]) => `${userName(uid)}: ${pct}% in this project`).join(' · ')}
                      {' '}— combined with existing projects this may exceed 100%.
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {!fetching && step === 3 && (
            <div className="space-y-4">
              {/* Budget (optional) */}
              <div className="p-3.5 rounded-xl border border-[#37353E]/12 space-y-2.5">
                <label className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#37353E] flex items-center gap-1.5">
                    <Wallet className="w-3.5 h-3.5 text-[#715A5A]" /> Baseline budget (optional)
                  </span>
                  <input
                    type="checkbox" checked={budget.enabled}
                    onChange={(e) => setBudget((b) => ({ ...b, enabled: e.target.checked }))}
                    className="w-4 h-4 accent-[#715A5A]"
                  />
                </label>
                {budget.enabled && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Field label="Total amount *">
                      <input
                        type="number" min={0} step="0.01" placeholder="50000"
                        value={budget.total_amount}
                        onChange={(e) => setBudget((b) => ({ ...b, total_amount: e.target.value }))}
                        className={inputCls}
                      />
                    </Field>
                    <Field label="Contingency">
                      <input
                        type="number" min={0} step="0.01" placeholder="5000"
                        value={budget.contingency_amount}
                        onChange={(e) => setBudget((b) => ({ ...b, contingency_amount: e.target.value }))}
                        className={inputCls}
                      />
                    </Field>
                    <Field label="Currency">
                      <select value={budget.currency} onChange={(e) => setBudget((b) => ({ ...b, currency: e.target.value }))} className={inputCls}>
                        <option>INR</option><option>USD</option><option>EUR</option><option>GBP</option>
                      </select>
                    </Field>
                  </div>
                )}
              </div>

              {/* Milestones */}
              <div className="p-3.5 rounded-xl border border-[#37353E]/12 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#37353E]">Initial milestones (optional)</span>
                  <button
                    type="button" onClick={() => setMilestones((m) => [...m, { title: '', due_date: plusDays(30), description: '' }])}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border border-[#37353E]/15 hover:border-[#715A5A]"
                  >
                    <Plus className="w-3 h-3" /> Add
                  </button>
                </div>
                {milestones.map((m, i) => (
                  <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_150px_auto] gap-2">
                    <input
                      type="text" placeholder="Milestone title" value={m.title}
                      onChange={(e) => setMilestones((rows) => rows.map((r, idx) => (idx === i ? { ...r, title: e.target.value } : r)))}
                      className={inputCls}
                    />
                    <input
                      type="date" value={m.due_date}
                      onChange={(e) => setMilestones((rows) => rows.map((r, idx) => (idx === i ? { ...r, due_date: e.target.value } : r)))}
                      className={inputCls}
                    />
                    <button
                      type="button" onClick={() => setMilestones((rows) => rows.filter((_, idx) => idx !== i))}
                      className="p-2 rounded-lg border border-[#37353E]/15 text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {!milestones.length && <p className="text-[11px] text-[#44444E]">None yet — tasks below still get auto task codes.</p>}
              </div>

              {/* Initial tasks */}
              <div className="p-3.5 rounded-xl border border-[#37353E]/12 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#37353E]">Initial tasks (optional)</span>
                  <button
                    type="button" onClick={() => setTasks((t) => [...t, { title: '', priority: 'Medium', due_date: plusDays(14), assignee: '' }])}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-[#715A5A] text-white hover:bg-[#5E4A4A]"
                  >
                    <Plus className="w-3 h-3" /> Add task
                  </button>
                </div>
                {tasks.map((t, i) => (
                  <div key={i} className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-xl bg-[#D3DAD9]/15">
                    <input
                      type="text" placeholder="Task title" value={t.title}
                      onChange={(e) => setTasks((rows) => rows.map((r, idx) => (idx === i ? { ...r, title: e.target.value } : r)))}
                      className={`${inputCls} sm:col-span-2`}
                    />
                    <select
                      value={t.priority}
                      onChange={(e) => setTasks((rows) => rows.map((r, idx) => (idx === i ? { ...r, priority: e.target.value } : r)))}
                      className={inputCls}
                    >
                      {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
                    </select>
                    <select
                      value={t.assignee || ''}
                      onChange={(e) => setTasks((rows) => rows.map((r, idx) => (idx === i ? { ...r, assignee: e.target.value } : r)))}
                      className={inputCls}
                    >
                      <option value="">Unassigned…</option>
                      {internalUsers.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
                    </select>
                    <input
                      type="date" value={t.due_date || ''}
                      onChange={(e) => setTasks((rows) => rows.map((r, idx) => (idx === i ? { ...r, due_date: e.target.value } : r)))}
                      className={`${inputCls} sm:col-span-1`}
                    />
                    <button
                      type="button" onClick={() => setTasks((rows) => rows.filter((_, idx) => idx !== i))}
                      className="p-2 rounded-lg border border-[#37353E]/15 text-rose-600 hover:bg-rose-50 justify-self-end"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {!tasks.length && <p className="text-[11px] text-[#44444E]">No initial tasks — you can assign work afterwards from Task Details.</p>}
              </div>

              <div className="p-3 rounded-xl bg-[#715A5A]/8 border border-[#715A5A]/25 text-[11px] text-[#44444E]">
                <strong className="text-[#37353E]">On create:</strong> project code minted, departments + allocations saved,
                notifications dispatched to the manager, team and client.
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#37353E]/12 flex items-center justify-between gap-3 bg-[#D3DAD9]/20">
          <button
            type="button"
            onClick={() => (step === 1 ? closeProjectWizard() : setStep((s) => s - 1))}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-[#37353E]/15 hover:bg-slate-50 disabled:opacity-50"
          >
            <ChevronLeft className="w-3.5 h-3.5" /> {step === 1 ? 'Cancel' : 'Back'}
          </button>

          <div className="flex items-center gap-2">
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => s + 1)}
                disabled={step === 1 && !step1Ok}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button" onClick={submit} disabled={loading || !step1Ok}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-40"
              >
                {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                {loading ? 'Creating…' : 'Create Project'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- shared input styling -------------------------------------------------
const inputCls =
  'w-full rounded-xl border border-[#37353E]/15 px-3 py-2 bg-white focus:outline-none focus:border-[#715A5A]';

function Field({ label, hint, error, children }) {
  return (
    <label className="block">
      <span className={`block font-semibold mb-1 ${error ? 'text-rose-600' : 'text-[#37353E]'}`}>{label}</span>
      {children}
      {hint && <span className={`block mt-0.5 text-[10px] ${error ? 'text-rose-600 font-bold' : 'text-[#44444E]/70'}`}>{hint}</span>}
    </label>
  );
}
