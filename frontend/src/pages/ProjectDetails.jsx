import { useEffect, useState } from 'react';
import { Calendar, CalendarCheck2, Clock, Building2, Mail, Phone, ListTodo, Loader2, ChevronRight, FolderPlus, Upload, Link2, Trash2, FileText } from 'lucide-react';
import { useApp, ProgressBar } from '../ui';
import { fmtINR } from '../data';
import { canEditProject, canManageProjectDept, canCreateProject, canChangeProjectDueDate } from '../access';
import { getRequest, postRequest, patchRequest, deleteRequest, uploadRequest, mediaUrl } from '../api';
import { relTime } from '../notifications';
import { useLiveSync } from '../realtime';

// Human labels for tasks_taskactivity.action (fallback: the raw action).
const ACT_LABEL = {
  created: 'Task created',
  status_changed: 'Status changed',
  progress_updated: 'Progress updated',
  due_date_changed: 'Due date changed',
  assignee_changed: 'Assignee changed',
  comment_posted: 'Comment posted',
  completed: 'Task completed',
  transferred: 'Task transferred',
  attachment_added: 'Attachment added',
  attachment_removed: 'Attachment removed',
  dependency_added: 'Dependency added',
  dependency_removed: 'Dependency removed',
};

// Project status choices — mirrors projects_project.status (Project.Status).
const STATUS_STYLES = {
  'Initiation': { cls: 'bg-slate-100 text-slate-700 border-slate-200', dot: 'bg-slate-400' },
  'Budgeted': { cls: 'bg-sky-50 text-sky-700 border-sky-200', dot: 'bg-sky-500' },
  'Active Development': { cls: 'bg-blue-50 text-blue-700 border-blue-200', dot: 'bg-blue-500' },
  'Testing & QA': { cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  'Deployed & Monitoring': { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
  'Closed': { cls: 'bg-slate-100 text-slate-700 border-slate-200', dot: 'bg-slate-500' },
};

const TASK_PILL = {
  'To Do': 'bg-slate-100 text-slate-700 border-slate-200',
  'In Progress': 'bg-blue-50 text-blue-700 border-blue-200',
  'In Review': 'bg-amber-50 text-amber-700 border-amber-200',
  Completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Blocked: 'bg-rose-50 text-rose-700 border-rose-200',
};

const TEAM_TONES = ['#37353E', '#715A5A', '#44444E', 'rgba(113,90,90,0.85)'];

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');

// Strict-render helper: real value from MySQL, or an explicit empty state.
const OrNotProvided = ({ value }) =>
  (value
    ? <>{value}</>
    : <span className="italic text-[#44444E]/70">Not provided</span>);

const EmptyList = ({ text = 'None added yet.' }) => (
  <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
    {text}
  </p>
);

export default function ProjectDetails() {
  const { navigate, role, showToast, activeProject, setActiveProject, myProjects, openProjectWizard, refreshProjects } = useApp();
  const [tab, setTab] = useState('milestones');

  // Live records from MySQL — never seeded with mock values
  const [tasks, setTasks] = useState([]);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [milestones, setMilestones] = useState([]);
  const [loadingMilestones, setLoadingMilestones] = useState(false);
  const [team, setTeam] = useState([]);
  const [loadingTeam, setLoadingTeam] = useState(false);
  // Team management (Admin & Manager) — add / remove members after creation
  const [addingMember, setAddingMember] = useState(false);
  const [savingMember, setSavingMember] = useState(false);
  const [removingId, setRemovingId] = useState(null);
  const [roster, setRoster] = useState([]);
  const [draft, setDraft] = useState({
    user_id: '', project_role: '', workload_pct: 25,
    allocated_from: '', allocated_to: '',
  });
  const [savingDue, setSavingDue] = useState(false);
  const [dueDraft, setDueDraft] = useState('');
  const [savingStatus, setSavingStatus] = useState(false);
  // Overall view: spent-to-date per project_code (from role-scoped /api/budgets/)
  const [spentByCode, setSpentByCode] = useState({});

  // Deliverables (projects_projectdocument)
  const [docs, setDocs] = useState([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docType, setDocType] = useState('Requirement');
  const [docLink, setDocLink] = useState('');
  const [docUploading, setDocUploading] = useState(false);

  const editable = canEditProject(role);            // Admin / Manager
  const canDept = canManageProjectDept(role);       // + Department Head (task assignment hint)
  const canDue = canChangeProjectDueDate(role);     // Admin / Manager (backend enforces 403)
  // Direct milestone / deliverable edits (backend DIRECT_EDIT): Admin, Manager, Dept Head.
  // Everyone else internal submits a change request instead.
  const canDirectEdit = ['Admin', 'Manager', 'Department Head'].includes(role);
  const mayReview = canDirectEdit;
  const isInternal = role !== 'Client';

  // Milestone create (direct) + change request (submit/review)
  const [milTitle, setMilTitle] = useState('');
  const [milDue, setMilDue] = useState('');
  const [milSaving, setMilSaving] = useState(false);
  const [crOpen, setCrOpen] = useState(false);
  const [crTargetType, setCrTargetType] = useState('Milestone');
  const [crAction, setCrAction] = useState('Create');
  const [crTargetId, setCrTargetId] = useState('');
  const [crTitle, setCrTitle] = useState('');
  const [crDesc, setCrDesc] = useState('');
  const [crDue, setCrDue] = useState('');
  const [crJust, setCrJust] = useState('');
  const [crSaving, setCrSaving] = useState(false);
  const [requests, setRequests] = useState([]);
  const [reviewBusy, setReviewBusy] = useState(null);

  // Real project from the Project Switcher — null while "All Projects" is selected
  const live = activeProject || null;
  const showOverall = !live && myProjects.length > 0;

  // Requirement documents (item 5) — download links on Project Details.
  // `requirement_documents` comes from the API; the legacy fallback parses
  // the semicolon-joined `requirements_doc_blob` URL list.
  const reqDocs = live?.requirement_documents?.length
    ? live.requirement_documents
    : String(live?.requirements_doc_blob || '')
      .split(';')
      .map((u) => u.trim())
      .filter(Boolean)
      .map((url) => ({ url, title: decodeURIComponent(url.split('/').pop() || 'Download') }));

  // Overall view: budget spend per project (Budget rows are RBAC-scoped)
  // + the newest task-activity row per project (GET /task-activity/latest/)
  const [latestActivity, setLatestActivity] = useState({});
  useEffect(() => {
    if (live?.id || !myProjects.length) { setSpentByCode({}); setLatestActivity({}); return undefined; }
    let alive = true;
    Promise.all([getRequest('/budgets/'), getRequest('/task-activity/latest/')])
      .then(([budgets, acts]) => {
        if (!alive) return;
        const blist = Array.isArray(budgets) ? budgets : budgets.results || [];
        const spentMap = {};
        blist.forEach((b) => { spentMap[b.project_code] = Number(b.spent_amount || 0); });
        setSpentByCode(spentMap);
        const alist = Array.isArray(acts) ? acts : acts.results || [];
        const actMap = {};
        alist.forEach((a) => { actMap[a.project] = a; });
        setLatestActivity(actMap);
      })
      .catch(() => { if (alive) { setSpentByCode({}); setLatestActivity({}); } });
    return () => { alive = false; };
  }, [live?.id, myProjects.length]);

  // Load the project's tasks (Project Switcher aware)
  useEffect(() => {
    if (!live?.id) { setTasks([]); setLoadingTasks(false); return; }
    let alive = true;
    setLoadingTasks(true);
    getRequest(`/tasks/?project=${live.id}`)
      .then((rows) => { if (alive) setTasks(Array.isArray(rows) ? rows : rows.results || []); })
      .catch(() => { if (alive) setTasks([]); })
      .finally(() => { if (alive) setLoadingTasks(false); });
    return () => { alive = false; };
  }, [live?.id]);

  // Milestones — GET /api/milestones/?project=<id>
  useEffect(() => {
    if (!live?.id) { setMilestones([]); return undefined; }
    let alive = true;
    setLoadingMilestones(true);
    getRequest(`/milestones/?project=${live.id}`)
      .then((rows) => { if (alive) setMilestones(Array.isArray(rows) ? rows : rows.results || []); })
      .catch(() => { if (alive) setMilestones([]); })
      .finally(() => { if (alive) setLoadingMilestones(false); });
    return () => { alive = false; };
  }, [live?.id]);

  // Assigned team — GET /api/allocations/?project=<id> (wizard "Team & Departments")
  const loadTeam = (id) => {
    if (!id) { setTeam([]); return; }
    setLoadingTeam(true);
    getRequest(`/allocations/?project=${id}`)
      .then((rows) => setTeam(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => setTeam([]))
      .finally(() => setLoadingTeam(false));
  };
  useEffect(() => { loadTeam(live?.id); }, [live?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Team management (writes RBAC-checked server-side: Admin & Manager) --
  const canManageTeam = role === 'Admin' || role === 'Manager';

  const openAddMember = () => {
    if (addingMember) { setAddingMember(false); return; }
    setDraft({
      user_id: '', project_role: '', workload_pct: 25,
      allocated_from: new Date().toISOString().slice(0, 10),
      allocated_to: live?.target_end_date || new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10),
    });
    setAddingMember(true);
    // Internal roster for the picker (TeamView already excludes Clients)
    getRequest('/team/')
      .then((rows) => setRoster(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => showToast('Could not load the staff roster.', 'error'));
  };

  const addMember = async () => {
    const picked = roster.find((u) => u.id === draft.user_id);
    if (!picked) { showToast('Pick a member to add.', 'error'); return; }
    if (!draft.project_role.trim()) { showToast('Enter their role on this project.', 'error'); return; }
    // Same >100% combined-workload warning rule as the create wizard
    const combined = Number(picked.workload_pct || 0) + Number(draft.workload_pct || 0);
    setSavingMember(true);
    try {
      await postRequest('/allocations/', {
        project: live.id,
        user: draft.user_id,
        project_role: draft.project_role.trim(),
        workload_pct: Number(draft.workload_pct),
        allocated_from: draft.allocated_from,
        allocated_to: draft.allocated_to,
      });
      showToast(`${picked.full_name} added to the team`);
      if (combined > 100) {
        setTimeout(
          () => showToast(`${picked.full_name} is now at ${combined}% combined workload across projects (limit 100%).`),
          2600,
        );
      }
      setAddingMember(false);
      loadTeam(live.id);
      refreshProjects();
    } catch (err) {
      showToast(err.message || 'Could not add the member.', 'error');
    } finally {
      setSavingMember(false);
    }
  };

  const removeMember = async (m) => {
    if (!window.confirm(
      `Remove ${m.user_name} from ${live.project_code}? Tasks already assigned to them stay assigned.`,
    )) return;
    setRemovingId(m.id);
    try {
      await deleteRequest(`/allocations/${m.id}/`);
      showToast(`${m.user_name} removed from the team`);
      loadTeam(live.id);
      refreshProjects();
    } catch (err) {
      showToast(err.message || 'Could not remove the member.', 'error');
    } finally {
      setRemovingId(null);
    }
  };

  // Keep the inline due-date draft in sync with the server value
  useEffect(() => { setDueDraft(live?.target_end_date || ''); }, [live?.id, live?.target_end_date]);

  const loadDocs = (id) => {
    if (!id) { setDocs([]); return; }
    setLoadingDocs(true);
    getRequest(`/project-documents/?project=${id}`)
      .then((rows) => setDocs(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => setDocs([]))
      .finally(() => setLoadingDocs(false));
  };
  useEffect(() => { loadDocs(live?.id); }, [live?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Milestone / deliverable change requests for this project
  const loadRequests = (id) => {
    if (!id || !isInternal) { setRequests([]); return; }
    getRequest(`/milestone-change-requests/?project=${id}`)
      .then((rows) => setRequests(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => setRequests([]));
  };
  useEffect(() => { loadRequests(live?.id); }, [live?.id, role]); // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time (item 7): project / milestone / task / document changes made in
  // another session refresh this page silently (no reload, no focus loss).
  useLiveSync(['project', 'milestone', 'task', 'project_document', 'allocation'], () => {
    refreshProjects();
    if (!live?.id) return;
    loadDocs(live.id);
    loadTeam(live.id);
    loadRequests(live.id);
    getRequest(`/milestones/?project=${live.id}`)
      .then((rows) => setMilestones(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => { /* keep the last milestone list */ });
  });

  // Direct milestone create (Admin / Manager / Department Head)
  const addMilestone = async () => {
    if (!milTitle.trim() || !live?.id) return;
    setMilSaving(true);
    try {
      await postRequest(`/projects/${live.id}/milestones/`, {
        title: milTitle.trim(),
        description: '',
        due_date: milDue || null,
      });
      setMilTitle(''); setMilDue('');
      showToast('Milestone created.', 'success');
      const rows = await getRequest(`/milestones/?project=${live.id}`);
      setMilestones(Array.isArray(rows) ? rows : rows.results || []);
    } catch (err) {
      showToast(err?.message || 'Could not create the milestone.', 'error');
    } finally { setMilSaving(false); }
  };

  // Submit a change request (Employee / Team Lead — also available to reviewers)
  const submitChangeRequest = async () => {
    if (!live?.id || !crTitle.trim() || !crJust.trim()) return;
    if (crAction === 'Change' && !crTargetId) { showToast('Pick the row you want changed.', 'error'); return; }
    setCrSaving(true);
    try {
      const payload = {
        project: live.id,
        target_type: crTargetType,
        action_type: crAction,
        target_id: crAction === 'Change' ? crTargetId : null,
        proposed_title: crTitle.trim(),
        proposed_description: crDesc.trim() || null,
        proposed_due_date: crDue || null,
        justification: crJust.trim(),
      };
      await postRequest('/milestone-change-requests/', payload);
      setCrOpen(false); setCrTitle(''); setCrDesc(''); setCrDue(''); setCrJust(''); setCrTargetId('');
      showToast('Change request submitted for review.', 'success');
      loadRequests(live.id);
    } catch (err) {
      showToast(err?.message || 'Could not submit the request.', 'error');
    } finally { setCrSaving(false); }
  };

  // Approve / reject (Admin / Manager / Department Head) — approval auto-applies
  const reviewRequest = async (id, decision) => {
    setReviewBusy(id);
    try {
      await postRequest(`/milestone-change-requests/${id}/${decision === 'Approved' ? 'approve' : 'reject'}/`, {});
      showToast(decision === 'Approved' ? 'Request approved and applied.' : 'Request rejected.', 'success');
      loadRequests(live.id);
      const rows = await getRequest(`/milestones/?project=${live.id}`);
      setMilestones(Array.isArray(rows) ? rows : rows.results || []);
      loadDocs(live.id);
    } catch (err) {
      showToast(err?.message || 'Could not review the request.', 'error');
    } finally { setReviewBusy(null); }
  };

  const changeTargets = crTargetType === 'Milestone'
    ? milestones.map((m) => ({ id: m.id, label: m.title }))
    : docs.filter((d) => d.doc_type === 'Deliverable').map((d) => ({ id: d.id, label: d.title }));

  const uploadDoc = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !live?.id) return;
    if (file.size > 10 * 1024 * 1024) { showToast('Files are limited to 10 MB'); return; }
    const fd = new FormData();
    fd.append('project', live.id);
    fd.append('title', docTitle.trim() || file.name);
    fd.append('doc_type', docType);
    if (docLink.trim()) fd.append('blob_url', docLink.trim());
    fd.append('file', file);
    setDocUploading(true);
    try {
      const created = await uploadRequest('/project-documents/', fd);
      setDocs((rows) => [created, ...rows]);
      setDocTitle(''); setDocLink('');
      showToast('Document uploaded');
    } catch (err) {
      showToast(err?.message || 'Could not upload the document');
    } finally {
      setDocUploading(false);
    }
  };

  const addDocLink = async (e) => {
    e.preventDefault();
    if (!live?.id || !docLink.trim()) { showToast('Paste a link to add'); return; }
    setDocUploading(true);
    try {
      const fd = new FormData();
      fd.append('project', live.id);
      fd.append('title', docTitle.trim() || 'Linked document');
      fd.append('doc_type', docType);
      fd.append('blob_url', docLink.trim());
      const created = await uploadRequest('/project-documents/', fd);
      setDocs((rows) => [created, ...rows]);
      setDocTitle(''); setDocLink('');
      showToast('Document link added');
    } catch (err) {
      showToast(err?.message || 'Could not add the link');
    } finally {
      setDocUploading(false);
    }
  };

  const removeDoc = async (id) => {
    try {
      await deleteRequest(`/project-documents/${id}/`);
      setDocs((rows) => rows.filter((d) => d.id !== id));
    } catch (err) {
      showToast(err?.message || 'Could not remove the document');
    }
  };

  const givenCount = tasks.length;
  const completedCount = tasks.filter((t) => t.status === 'Completed').length;

  // Dynamic completion = completed_tasks / total_tasks (recalculated by Django
  // signals on every task assign/update/complete/delete).
  const taskPct = givenCount ? Math.round((completedCount / givenCount) * 100) : 0;
  const pct = live ? Math.round(live.completion_percentage ?? taskPct) : 0;

  // PATCH /api/projects/<id>/due-date/ — Admin & Manager only
  const saveDueDate = (value) => {
    if (!live?.id || !value || value === live.target_end_date) return;
    setSavingDue(true);
    patchRequest(`/projects/${live.id}/due-date/`, { due_date: value })
      .then(() => { showToast('Project due date updated'); refreshProjects(); })
      .catch((err) => { showToast(err?.message || 'Could not update the due date'); setDueDraft(live.target_end_date || ''); })
      .finally(() => setSavingDue(false));
  };

  // PATCH /api/projects/<id>/ { status } — Admin & Manager only (select reverts on error)
  const saveStatus = (value) => {
    if (!live?.id || !value || value === live.status) return;
    setSavingStatus(true);
    patchRequest(`/projects/${live.id}/`, { status: value })
      .then(() => { showToast(`Project status set to ${value}`); refreshProjects(); })
      .catch((err) => showToast(err?.message || 'Could not update the project status'))
      .finally(() => setSavingStatus(false));
  };

  // ── Clean slate: 0 projects — nothing to render but an empty state ──────
  if (!myProjects.length) {
    return (
      <div className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-8 sm:p-12 text-center space-y-4">
        <span className="inline-flex w-12 h-12 rounded-2xl bg-[#D3DAD9]/50 items-center justify-center mx-auto">
          <FolderPlus className="w-6 h-6 text-[#715A5A]" />
        </span>
        <h2 className="text-lg font-bold text-[#37353E]">No projects yet</h2>
        <p className="text-sm text-[#44444E] max-w-md mx-auto leading-relaxed">
          {canCreateProject(role)
            ? 'Create the first project — projects and their tasks are stored in MySQL and appear here as soon as they are created.'
            : 'No projects in your scope yet. An Admin or Manager creates projects; they show up here once they are assigned to you.'}
        </p>
        {canCreateProject(role) && (
          <button
            type="button" onClick={openProjectWizard}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white transition-colors"
          >
            <FolderPlus className="w-4 h-4" /> Create New Project
          </button>
        )}
      </div>
    );
  }

  // ── "All Projects" scope: overall view — one card per project in scope ──
  // Card fields: name · PM · budget · spent · overall progress · start ·
  // deadline · given tasks · completed tasks. Select a card to drill in.
  if (showOverall) {
    return (
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-[#37353E]">Overall Project View</h2>
            <p className="text-xs text-[#44444E]">
              All {myProjects.length} project{myProjects.length === 1 ? '' : 's'} in your scope —
              budget, spend, progress, and deadlines at a glance. Select a card to open its details.
            </p>
          </div>
          {canCreateProject(role) && (
            <button
              type="button"
              onClick={openProjectWizard}
              title="Create New Project (Admin & Manager only)"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white shadow-xs transition-all"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Create New Project</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {myProjects.map((p) => {
            const budget = p.budget_total != null && p.budget_total !== '' ? Number(p.budget_total) : null;
            const spent = budget != null ? (spentByCode[p.project_code] ?? 0) : null;
            const pct = Math.round(p.completion_percentage ?? 0);
            const act = latestActivity[p.id];
            const actText = act ? (act.details || ACT_LABEL[act.action] || act.action) : '';
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setActiveProject(p.id)}
                title={`Open ${p.name}`}
                className="text-left p-4 rounded-2xl bg-white border border-[#37353E]/15 shadow-sm hover:border-[#715A5A] hover:shadow-md transition-all space-y-3.5"
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="min-w-0">
                    <span className="font-mono text-[10px] font-bold text-[#715A5A]">{p.project_code}</span>
                    <p className="text-sm font-bold text-[#37353E] truncate mt-0.5">{p.name}</p>
                    <p className="text-[11px] text-[#44444E] truncate mt-0.5">
                      PM: <strong className="text-[#37353E]">{p.manager_name || 'Not assigned'}</strong>
                    </p>
                  </div>
                  <span className={`shrink-0 inline-flex items-center gap-1.5 pl-2 pr-2 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_STYLES[p.status]?.cls || STATUS_STYLES['Initiation'].cls}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${STATUS_STYLES[p.status]?.dot || 'bg-slate-400'}`} />
                    {p.status}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="p-2 rounded-xl bg-[#D3DAD9]/30 border border-[#37353E]/10 text-center">
                    <p className="text-xs font-bold text-[#37353E] truncate">{budget != null ? fmtINR(budget) : '—'}</p>
                    <p className="text-[10px] text-[#44444E]">Budget</p>
                  </div>
                  <div className="p-2 rounded-xl bg-[#D3DAD9]/30 border border-[#37353E]/10 text-center">
                    <p className="text-xs font-bold text-[#715A5A] truncate">{spent != null ? fmtINR(spent) : '—'}</p>
                    <p className="text-[10px] text-[#44444E]">Spent</p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#44444E]">Overall Progress</span>
                    <span className="font-bold text-[#37353E]">{pct}%</span>
                  </div>
                  <ProgressBar pct={pct} h="h-2" />
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px] text-[#44444E]">
                  <span className="flex items-center gap-1 truncate">
                    <Calendar className="w-3 h-3 text-[#715A5A] shrink-0" />
                    Start: <strong className="text-[#37353E]">{fmtDate(p.start_date)}</strong>
                  </span>
                  <span className="flex items-center gap-1 truncate">
                    <CalendarCheck2 className="w-3 h-3 text-[#715A5A] shrink-0" />
                    Due: <strong className="text-[#37353E]">{fmtDate(p.target_end_date)}</strong>
                  </span>
                </div>

                {/* Latest summary — newest task-activity row for this project */}
                <div className="space-y-0.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#44444E]">Latest Summary</p>
                  {act ? (
                    <>
                      <p
                        className="text-[11px] text-[#37353E] truncate"
                        title={`${act.task_code} — ${act.task_title}: ${actText}`}
                      >
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => { e.stopPropagation(); navigate('task', act.task); }}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); navigate('task', act.task); } }}
                          className="font-mono font-bold text-[#715A5A] hover:underline cursor-pointer"
                        >
                          {act.task_code}
                        </span>
                        <span className="text-[#37353E]/30"> · </span>
                        {actText}
                      </p>
                      <p className="text-[10px] text-[#44444E] truncate">
                        {act.actor_name} · {relTime(act.created_at)}
                      </p>
                    </>
                  ) : (
                    <p className="text-[11px] italic text-[#44444E]/70">No activity yet.</p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[#D3DAD9]/70 text-[11px]">
                  <span className="text-[#44444E]">Given Tasks: <strong className="text-[#37353E]">{p.tasks_total ?? 0}</strong></span>
                  <span className="text-[#44444E]">Completed: <strong className="text-[#715A5A]">{p.tasks_completed ?? 0}</strong></span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const code = live.project_code;
  const title = live.name;
  const startDate = live.start_date;
  const endDate = live.target_end_date;
  const managerName = live.manager_name;
  const clientName = live.client_name;
  const durationDays = startDate && endDate
    ? Math.max(0, Math.round((new Date(endDate) - new Date(startDate)) / 864e5))
    : null;

  return (
    <div className="space-y-5">
      <article className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm overflow-hidden">
        {/* ZONE 1: header, status, timeline, progress, PM */}
        <section className="p-5 sm:p-6 border-b border-[#D3DAD9]/70 space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-8 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[#37353E] text-white">
                    {code}
                  </span>
                  <h2 className="text-xl sm:text-2xl font-bold text-[#37353E]">{title}</h2>
                  <p className="text-[11px] text-[#44444E]">
                    {live.methodology} · {live.my_role} · {live.tasks_total ?? 0} tasks ·{' '}
                    {live.departments?.length ? live.departments.join(', ') : 'No departments linked'}
                  </p>
                </div>

                <div className={`inline-flex items-center gap-2 pl-3 pr-2.5 py-1.5 rounded-full border text-xs font-semibold ${STATUS_STYLES[live.status]?.cls || STATUS_STYLES['Initiation'].cls}`}>
                  <span className={`w-2 h-2 rounded-full ${STATUS_STYLES[live.status]?.dot || 'bg-slate-400'}`} />
                  {editable ? (
                    <select
                      aria-label="Project Status" value={live.status} disabled={savingStatus}
                      onChange={(e) => saveStatus(e.target.value)}
                      className="bg-transparent focus:outline-none cursor-pointer pr-1 font-semibold appearance-none disabled:cursor-wait"
                      title="Edit the project status (Admin & Manager)"
                    >
                      {Object.keys(STATUS_STYLES).map((s) => (
                        <option key={s} value={s} className="bg-white text-[#37353E]">{s}</option>
                      ))}
                    </select>
                  ) : (
                    <span title={`View-only access for ${role}`} className="pr-1 font-semibold">{live.status}</span>
                  )}
                </div>
              </div>

              <p className="text-sm text-[#44444E] leading-relaxed">
                <OrNotProvided value={live.description} />
              </p>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[#44444E] bg-[#D3DAD9]/30 border border-[#37353E]/10 rounded-xl px-3.5 py-2.5">
                <div className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-[#715A5A]" />
                  <span>Start:</span><strong className="text-[#37353E]">{fmtDate(startDate)}</strong>
                </div>
                <span className="text-[#37353E]/25 hidden sm:inline">|</span>
                <div className="flex items-center gap-1.5">
                  <CalendarCheck2 className="w-3.5 h-3.5 text-[#715A5A]" />
                  <span>End:</span>
                  {canDue ? (
                    <input
                      type="date"
                      aria-label="Project due date"
                      value={dueDraft}
                      disabled={savingDue}
                      onChange={(e) => { setDueDraft(e.target.value); saveDueDate(e.target.value); }}
                      className="font-bold text-[#37353E] bg-transparent border-b border-dashed border-[#715A5A]/50 focus:outline-none focus:border-[#715A5A] cursor-pointer disabled:opacity-60"
                      title="Edit the project due date (Admin & Manager only)"
                    />
                  ) : (
                    <strong className="text-[#37353E]">{fmtDate(endDate)}</strong>
                  )}
                  {savingDue && <Loader2 className="w-3 h-3 animate-spin text-[#715A5A]" />}
                </div>
                <span className="text-[#37353E]/25 hidden sm:inline">|</span>
                <div className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#715A5A]" />
                  <span>Duration:</span>
                  <strong className="text-[#37353E]">{durationDays === null ? '—' : `${durationDays} days`}</strong>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#44444E]">Overall Completion</span>
                  <span className="font-bold text-[#37353E]" title="completed_tasks / total_tasks × 100 (recalculated on every task change)">
                    {pct}% Complete · {completedCount}/{givenCount} tasks
                  </span>
                </div>
                <ProgressBar pct={pct} h="h-2.5" />
              </div>
            </div>

            {/* PM card */}
            <div className="lg:col-span-4 bg-[#D3DAD9]/25 border border-[#37353E]/12 rounded-xl p-4 space-y-4">
              <div className="space-y-2.5">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Project Manager</h3>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => live.manager_id && navigate('team', live.manager_id)}
                    disabled={!live.manager_id}
                    title={managerName ? `Open ${managerName} in Team Details` : undefined}
                    className={`w-10 h-10 rounded-full bg-[#37353E] text-white text-xs font-bold flex items-center justify-center shrink-0 transition-colors ${live.manager_id ? 'hover:bg-[#715A5A] cursor-pointer' : 'cursor-default'}`}
                  >
                    {(managerName || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}
                  </button>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#37353E] truncate">
                      {live.manager_id ? (
                        <button
                          type="button"
                          onClick={() => navigate('team', live.manager_id)}
                          title={`Open ${managerName} in Team Details`}
                          className="hover:text-[#715A5A] hover:underline text-left"
                        >
                          <OrNotProvided value={managerName} />
                        </button>
                      ) : (
                        <OrNotProvided value={managerName} />
                      )}
                    </p>
                    <p className="text-xs text-[#44444E] truncate">{live.methodology} delivery</p>
                  </div>
                </div>
              </div>
              <hr className="border-[#37353E]/10" />
              <div className="grid grid-cols-2 gap-2 text-center">
                <button
                  type="button" onClick={() => navigate('team')}
                  className="p-2.5 rounded-xl bg-white border border-[#37353E]/10 hover:border-[#715A5A] transition-colors"
                >
                  <p className="text-sm font-bold text-[#37353E]">{loadingTeam ? '…' : team.length}</p>
                  <p className="text-[11px] text-[#44444E]">Team Members</p>
                </button>
                <button
                  type="button" onClick={() => navigate('budget')}
                  className="p-2.5 rounded-xl bg-white border border-[#37353E]/10 hover:border-[#715A5A] transition-colors"
                >
                  <p className="text-sm font-bold text-[#715A5A]">
                    {live.budget_total ? fmtINR(Number(live.budget_total)) : '—'}
                  </p>
                  <p className="text-[11px] text-[#44444E]">Budget</p>
                </button>
              </div>
              {canCreateProject(role) && (
                <button
                  type="button" onClick={openProjectWizard}
                  title="Create New Project (Admin & Manager only)"
                  className="w-full p-2.5 rounded-xl bg-[#715A5A] hover:bg-[#5E4A4A] text-white text-xs font-bold transition-colors"
                >
                  + New Project
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Tasks: every task of this project with Given / Completed counts */}
        <section className="p-5 sm:p-6 border-b border-[#D3DAD9]/70 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <ListTodo className="w-4 h-4 text-[#715A5A]" />
              <span>Tasks · {code}</span>
            </h3>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
              <span className="px-2.5 py-0.5 rounded-full bg-[#D3DAD9]/50 text-[#37353E]">
                Given Tasks: {givenCount}
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                Completed Tasks: {completedCount}
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-[#715A5A]/15 text-[#715A5A]">{pct}% complete</span>
            </div>
          </div>

          {loadingTasks ? (
            <p className="flex items-center gap-2 text-xs text-[#44444E] py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading tasks…
            </p>
          ) : tasks.length ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {tasks.map((t) => (
                <button
                  key={t.id} type="button" onClick={() => navigate('task', t.id)}
                  title={`Open ${t.task_code} in Task Details`}
                  className="text-left p-3 rounded-xl border border-[#37353E]/12 bg-white hover:border-[#715A5A] transition-all"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-bold bg-[#37353E] text-white px-1.5 py-0.5 rounded">
                      {t.task_code}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold border ${TASK_PILL[t.status] || TASK_PILL['To Do']}`}>
                      {t.status}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-[#37353E] mt-1.5 truncate">{t.title}</p>
                  <p className="text-[10px] text-[#44444E] mt-0.5 flex items-center gap-1">
                    <span className="truncate">{t.assignee_name || 'Unassigned'}{t.due_date ? ` · due ${t.due_date}` : ''}</span>
                    <ChevronRight className="w-3 h-3 ml-auto shrink-0 opacity-50" />
                  </p>
                </button>
              ))}
            </div>
          ) : (
            <EmptyList text={`No tasks yet${canDept ? ' — assign the first one from Task Details.' : '.'}`} />
          )}
        </section>

        {/* ZONE 2: objectives + client details — API values only */}
        <section className="p-5 sm:p-6 border-b border-[#D3DAD9]/70">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-stretch">
            <div className="p-4 rounded-xl border border-[#37353E]/12 bg-white space-y-3">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Project Objectives</h3>
              <div className="space-y-2.5 text-xs sm:text-sm text-[#44444E]">
                <p>
                  <strong className="text-[#37353E]">Goals:</strong>{' '}
                  <OrNotProvided value={live.objectives} />
                </p>
                <p>
                  <strong className="text-[#37353E]">Requirements:</strong>{' '}
                  {reqDocs.length ? (
                    <span className="inline-flex flex-wrap gap-1.5 align-middle">
                      {reqDocs.map((d, i) => (
                        <a
                          key={d.id || `${d.url}-${i}`}
                          href={mediaUrl(d.url)}
                          target="_blank" rel="noreferrer"
                          title={`Download ${d.title || 'requirement document'}`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#715A5A]/10 text-[#715A5A] text-[11px] font-semibold hover:bg-[#715A5A]/20 border border-[#715A5A]/20"
                        >
                          <FileText className="w-3 h-3 shrink-0" />
                          <span className="max-w-[180px] truncate">{d.title || 'Download'}</span>
                        </a>
                      ))}
                    </span>
                  ) : (
                    <OrNotProvided value={live.requirements_doc_blob} />
                  )}
                </p>
                <p>
                  <strong className="text-[#37353E]">Expected Outcomes:</strong>{' '}
                  <span className="italic text-[#44444E]/70">Not provided</span>
                </p>
              </div>
            </div>

            <div className="p-4 rounded-xl border border-[#37353E]/12 bg-[#D3DAD9]/20 space-y-3">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Client Details</h3>
              <div className="space-y-2 text-xs sm:text-sm text-[#44444E]">
                <div className="flex items-center gap-2.5">
                  <Building2 className="w-4 h-4 text-[#715A5A] shrink-0" />
                  <span className="font-semibold text-[#37353E]"><OrNotProvided value={clientName} /></span>
                </div>
                <div className="flex items-center gap-2.5">
                  <Mail className="w-4 h-4 text-[#715A5A] shrink-0" />
                  <span className="font-mono text-[11px]"><OrNotProvided value={live.client_email} /></span>
                </div>
                <div className="flex items-center gap-2.5">
                  <Phone className="w-4 h-4 text-[#715A5A] shrink-0" />
                  <span className="italic text-[#44444E]/70">Not provided</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ZONE 3: departments, team, milestones & deliverables */}
        <section className="p-5 sm:p-6 space-y-6 bg-[#D3DAD9]/15">
          <div className="space-y-2.5">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Departments Involved</h3>
            <div className="flex flex-wrap gap-2">
              {live.departments?.length
                ? live.departments.map((d) => (
                    <span key={d} className="px-3 py-1 rounded-full text-xs font-semibold bg-white text-[#37353E] border border-[#37353E]/15">
                      {d}
                    </span>
                  ))
                : <span className="text-[11px] text-[#44444E]">None added yet.</span>}
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Assigned Team</h3>
              <div className="flex items-center gap-3">
                {canManageTeam && (
                  <button
                    type="button"
                    onClick={openAddMember}
                    className={`text-xs font-bold hover:underline ${addingMember ? 'text-[#44444E]' : 'text-[#715A5A]'}`}
                  >
                    {addingMember ? 'Cancel' : '+ Add member'}
                  </button>
                )}
                <button type="button" onClick={() => navigate('team')} className="text-xs font-semibold text-[#715A5A] hover:underline">
                  Manage Full Team →
                </button>
              </div>
            </div>

            {/* Inline add-member form (Admin & Manager) */}
            {addingMember && (
              <div className="p-3.5 rounded-xl border border-[#715A5A]/30 bg-white space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <select
                    value={draft.user_id}
                    onChange={(e) => setDraft((d) => ({ ...d, user_id: e.target.value }))}
                    disabled={savingMember}
                    className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs bg-white focus:outline-none focus:border-[#715A5A] disabled:opacity-60"
                  >
                    <option value="">Select member…</option>
                    {roster
                      .filter((u) => !team.some((m) => m.user_id === u.id))
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name} · {u.role_name || u.role} · {u.workload_pct || 0}% loaded
                        </option>
                      ))}
                  </select>
                  <input
                    type="text"
                    placeholder="Project role (e.g. Backend Engineer)"
                    value={draft.project_role}
                    onChange={(e) => setDraft((d) => ({ ...d, project_role: e.target.value }))}
                    disabled={savingMember}
                    className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs bg-white focus:outline-none focus:border-[#715A5A] disabled:opacity-60"
                  />
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={draft.workload_pct}
                    onChange={(e) => setDraft((d) => ({ ...d, workload_pct: e.target.value }))}
                    disabled={savingMember}
                    title="Workload % on this project (0–100)"
                    className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs bg-white focus:outline-none focus:border-[#715A5A] disabled:opacity-60"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="date"
                      value={draft.allocated_from}
                      onChange={(e) => setDraft((d) => ({ ...d, allocated_from: e.target.value }))}
                      disabled={savingMember}
                      title="Allocated from"
                      className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs bg-white focus:outline-none focus:border-[#715A5A] disabled:opacity-60"
                    />
                    <input
                      type="date"
                      value={draft.allocated_to}
                      onChange={(e) => setDraft((d) => ({ ...d, allocated_to: e.target.value }))}
                      disabled={savingMember}
                      title="Allocated to"
                      className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs bg-white focus:outline-none focus:border-[#715A5A] disabled:opacity-60"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-[11px] text-[#44444E]">
                    Combined workload above 100% raises the same warning as the create wizard.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setAddingMember(false)}
                      disabled={savingMember}
                      className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-[#37353E]/15 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={addMember}
                      disabled={savingMember}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-50"
                    >
                      {savingMember && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {savingMember ? 'Adding…' : 'Add to team'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {loadingTeam ? (
              <p className="flex items-center gap-2 text-xs text-[#44444E] py-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading team…
              </p>
            ) : team.length ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {team.map((m, i) => (
                  <div
                    key={m.id}
                    role={m.user_id ? 'button' : undefined}
                    tabIndex={m.user_id ? 0 : undefined}
                    onClick={() => m.user_id && navigate('team', m.user_id)}
                    onKeyDown={(e) => { if (m.user_id && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); navigate('team', m.user_id); } }}
                    title={m.user_id ? `Open ${m.user_name} in Team Details` : undefined}
                    className={`flex items-center gap-2.5 p-2.5 rounded-xl bg-white border border-[#37353E]/12 text-left transition-colors ${m.user_id ? 'hover:border-[#715A5A] cursor-pointer' : 'cursor-default'}`}
                  >
                    <span
                      className="w-8 h-8 rounded-full text-white text-xs font-bold flex items-center justify-center shrink-0"
                      style={{ background: TEAM_TONES[i % TEAM_TONES.length] }}
                    >
                      {(m.user_name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1 block">
                      <span className="text-xs font-bold text-[#37353E] truncate block">{m.user_name}</span>
                      <span className="text-[11px] text-[#44444E] truncate block">
                        {m.project_role || 'Team member'}
                        {m.workload_pct != null ? ` · ${m.workload_pct}%` : ''}
                      </span>
                    </span>
                    {canManageTeam && (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); removeMember(m); }}
                        disabled={removingId === m.id}
                        title={`Remove ${m.user_name} from this project`}
                        aria-label={`Remove ${m.user_name} from this project`}
                        className="p-1.5 rounded-lg border border-[#37353E]/10 text-rose-600 hover:bg-rose-50 shrink-0 disabled:opacity-40"
                      >
                        {removingId === m.id
                          ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          : <Trash2 className="w-3.5 h-3.5" />}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyList />
            )}
          </div>

          {/* Milestones / Deliverables tabs */}
          <div className="bg-white rounded-xl border border-[#37353E]/15 overflow-hidden">
            <div className="flex items-center gap-1 p-2 bg-[#D3DAD9]/35 border-b border-[#37353E]/10">
              <button
                type="button" onClick={() => setTab('milestones')}
                className={`px-3.5 py-1.5 rounded-lg text-xs transition-all ${
                  tab === 'milestones' ? 'font-bold bg-[#37353E] text-white' : 'font-semibold text-[#44444E] hover:bg-white/60'
                }`}
              >
                Milestones ({milestones.length})
              </button>
              <button
                type="button" onClick={() => setTab('deliverables')}
                className={`px-3.5 py-1.5 rounded-lg text-xs transition-all ${
                  tab === 'deliverables' ? 'font-bold bg-[#37353E] text-white' : 'font-semibold text-[#44444E] hover:bg-white/60'
                }`}
              >
                Deliverables ({docs.length})
              </button>
            </div>

            {tab === 'milestones' ? (
              <div className="p-4 space-y-2.5">
                {loadingMilestones ? (
                  <p className="flex items-center gap-2 text-xs text-[#44444E] py-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading milestones…
                  </p>
                ) : milestones.length ? (
                  milestones.map((m) => (
                    <div key={m.id} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[#37353E]/12">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[#37353E] truncate">{m.title}</p>
                        {m.description && (
                          <p className="text-[11px] text-[#44444E] truncate mt-0.5">{m.description}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="text-[11px] font-medium text-[#44444E]">{fmtDate(m.due_date)}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            m.is_completed
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : m.client_approved
                                ? 'bg-sky-50 text-sky-700 border-sky-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {m.is_completed ? 'Completed' : m.client_approved ? 'Client Approved' : 'Pending'}
                        </span>
                        {!canDirectEdit && isInternal && (
                          <button
                            type="button"
                            onClick={() => { setCrTargetType('Milestone'); setCrAction('Change'); setCrTargetId(m.id); setCrTitle(m.title); setCrDesc(m.description || ''); setCrDue(m.due_date || ''); setCrOpen(true); }}
                            className="text-[11px] font-semibold text-[#715A5A] hover:underline"
                          >
                            Request change
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                ) : (
                  <EmptyList text={canDirectEdit ? 'No milestones yet - add the first one below.' : undefined} />
                )}

                {/* Pending change requests — reviewers approve/reject, approval auto-applies */}
                {requests.filter((r) => r.status === 'Pending').length > 0 && (
                  <div className="border-t border-[#D3DAD9]/70 pt-3 space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">
                      Change requests ({requests.filter((r) => r.status === 'Pending').length} pending)
                    </p>
                    {requests.map((r) => (
                      <div key={r.id} className="flex items-start justify-between gap-3 p-2.5 rounded-xl bg-[#D3DAD9]/25 border border-[#37353E]/10">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#37353E] truncate">
                            {r.action_type} {r.target_type.toLowerCase()} &ldquo;{r.proposed_title}&rdquo;
                          </p>
                          <p className="text-[11px] text-[#44444E] mt-0.5">{r.justification}</p>
                          <p className="text-[10px] text-[#44444E]/80 mt-0.5">
                            {r.requested_by_name || 'Someone'} · {fmtDate(r.created_at)}
                          </p>
                        </div>
                        <div className="shrink-0 flex items-center gap-2">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            r.status === 'Approved' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : r.status === 'Rejected' ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                            {r.status}
                          </span>
                          {r.status === 'Pending' && mayReview && (
                            <>
                              <button type="button" disabled={reviewBusy === r.id} onClick={() => reviewRequest(r.id, 'Approved')}
                                className="px-2.5 py-1 rounded-lg bg-[#715A5A] hover:bg-[#5E4A4A] text-white text-[11px] font-bold disabled:opacity-60">
                                Approve
                              </button>
                              <button type="button" disabled={reviewBusy === r.id} onClick={() => reviewRequest(r.id, 'Rejected')}
                                className="px-2.5 py-1 rounded-lg bg-white border border-[#37353E]/15 text-[#37353E] text-[11px] font-bold disabled:opacity-60">
                                Reject
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Direct create (Admin / Manager / Department Head) vs change request */}
                {canDirectEdit ? (
                  <div className="border-t border-[#D3DAD9]/70 pt-3 space-y-2.5">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Add milestone</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input value={milTitle} onChange={(e) => setMilTitle(e.target.value)} placeholder="Milestone title"
                        className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30" />
                      <input type="date" value={milDue} onChange={(e) => setMilDue(e.target.value)}
                        className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30" />
                      <button type="button" onClick={addMilestone} disabled={milSaving || !milTitle.trim() || !milDue}
                        className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold bg-[#37353E] text-white hover:bg-[#2C2A33] disabled:opacity-50">
                        {milSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderPlus className="w-3.5 h-3.5" />}
                        Create milestone
                      </button>
                    </div>
                  </div>
                ) : isInternal && (
                  <div className="border-t border-[#D3DAD9]/70 pt-3">
                    <button type="button" onClick={() => { setCrAction('Create'); setCrTargetId(''); setCrTitle(''); setCrDesc(''); setCrDue(''); setCrJust(''); setCrOpen((v) => !v); }}
                      className="inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border border-[#37353E]/20 text-[#37353E] hover:bg-[#D3DAD9]/30">
                      <FolderPlus className="w-3.5 h-3.5" /> {crOpen ? 'Close' : 'Request new milestone / change'}
                    </button>
                  </div>
                )}

                {/* Change-request form for Employee / Team Lead (and reviewers) */}
                {crOpen && !canDirectEdit && isInternal && (
                  <div className="border-t border-[#D3DAD9]/70 pt-3 space-y-2.5">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Submit change request</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <select value={crTargetType} onChange={(e) => { setCrTargetType(e.target.value); setCrTargetId(''); }}
                        className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30">
                        <option value="Milestone">Milestone</option>
                        <option value="Deliverable">Deliverable</option>
                      </select>
                      <select value={crAction} onChange={(e) => { setCrAction(e.target.value); setCrTargetId(''); }}
                        className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30">
                        <option value="Create">Create new</option>
                        <option value="Change">Change existing</option>
                      </select>
                      {crAction === 'Change' && (
                        <select value={crTargetId} onChange={(e) => setCrTargetId(e.target.value)}
                          className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30">
                          <option value="">Select {crTargetType.toLowerCase()}…</option>
                          {changeTargets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                        </select>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input value={crTitle} onChange={(e) => setCrTitle(e.target.value)} placeholder="Proposed title"
                        className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30" />
                      <input type="date" value={crDue} onChange={(e) => setCrDue(e.target.value)} placeholder="Proposed due date"
                        className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30" />
                      <input value={crDesc} onChange={(e) => setCrDesc(e.target.value)} placeholder="Description (optional)"
                        className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30" />
                    </div>
                    <textarea value={crJust} onChange={(e) => setCrJust(e.target.value)} rows={2} placeholder="Justification (required)"
                      className="w-full rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30" />
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={submitChangeRequest} disabled={crSaving || !crTitle.trim() || !crJust.trim()}
                        className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#37353E] text-white hover:bg-[#2C2A33] disabled:opacity-50">
                        {crSaving ? 'Submitting…' : 'Submit for approval'}
                      </button>
                      <span className="text-[10px] text-[#44444E]">Notified: Project Manager + Department Head</span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 space-y-3">
                {loadingDocs ? (
                  <p className="flex items-center gap-2 text-xs text-[#44444E] py-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading deliverables…
                  </p>
                ) : docs.length ? (
                  <div className="space-y-2.5">
                    {docs.map((d) => (
                      <div key={d.id} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[#37353E]/12">
                        <div className="min-w-0 flex items-start gap-2.5">
                          <FileText className="w-4 h-4 text-[#715A5A] mt-0.5 shrink-0" />
                          <div className="min-w-0">
                            <a href={mediaUrl(d.blob_url)} target="_blank" rel="noreferrer" className="text-xs font-semibold text-[#37353E] hover:text-[#715A5A] hover:underline truncate block">
                              {d.title}
                            </a>
                            <p className="text-[10px] text-[#44444E]">{d.doc_type}{d.uploaded_by_name ? ` · ${d.uploaded_by_name}` : ''}</p>
                          </div>
                        </div>
                        {canDept && (
                          <button type="button" onClick={() => removeDoc(d.id)} className="text-[#44444E]/50 hover:text-rose-600 shrink-0" title="Remove">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyList text="None added yet — no deliverable documents have been uploaded for this project." />
                )}

                {canDept && (
                  <div className="border-t border-[#D3DAD9]/70 pt-3 space-y-2.5">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Add deliverable</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="Title (optional)" className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30" />
                      <select value={docType} onChange={(e) => setDocType(e.target.value)} className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30">
                        {['Requirement', 'Architecture', 'Contract', 'Closure Report', 'Deliverable'].map((t) => <option key={t} value={t}>{t}</option>)}
                      </select>
                      <input value={docLink} onChange={(e) => setDocLink(e.target.value)} placeholder="Link (optional)" className="rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30" />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white cursor-pointer ${docUploading ? 'opacity-60 pointer-events-none' : ''}`}>
                        {docUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                        <span>{docUploading ? 'Saving…' : 'Upload file'}</span>
                        <input type="file" className="hidden" onChange={uploadDoc} disabled={docUploading} />
                      </label>
                      <button type="button" onClick={addDocLink} disabled={docUploading || !docLink.trim()} className="inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border border-[#37353E]/20 text-[#37353E] hover:bg-[#D3DAD9]/30 disabled:opacity-50">
                        <Link2 className="w-3.5 h-3.5" /> Add link
                      </button>
                      <span className="text-[10px] text-[#44444E]">File or link · max 10 MB</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </article>
    </div>
  );
}
