import { useEffect, useRef, useState } from 'react';
import { Copy, Activity, ArrowRight, Plus, ListTodo, X, Loader2, AlertTriangle, UserPlus, GitCommitHorizontal, Check, Paperclip, Trash2, Link2, Upload, CheckSquare } from 'lucide-react';
import { useApp, ProgressBar, copyText } from '../ui';
import { TSK_STAGES } from '../data';
import { canUpdateTask, canAssignTask, canCompleteTask, canChangeTaskDueDate, accessLevel } from '../access';
import { getRequest, postRequest, patchRequest, deleteRequest, uploadRequest, mediaUrl } from '../api';
import { relTime } from '../notifications';

const NEXT_LABEL = { 'To Do': 'Start Task', 'In Progress': 'Submit for Review', 'In Review': 'Mark Completed', Completed: 'Reopen Task' };
const NEXT_STAGE = { 'To Do': 'In Progress', 'In Progress': 'In Review', 'In Review': 'Completed', Completed: 'In Progress' };
// Progress shown by the tracking bar — derived from the task's real status
// (there is no checklist model; the page never renders mock steps).
const STATUS_PROGRESS = { 'To Do': 0, 'In Progress': 50, 'In Review': 75, Completed: 100, Blocked: 0 };

const STATUS_PILL = {
  'To Do': 'bg-slate-100 text-slate-700 border-slate-200',
  'In Progress': 'bg-blue-50 text-blue-700 border-blue-200',
  'In Review': 'bg-amber-50 text-amber-700 border-amber-200',
  Completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Blocked: 'bg-rose-50 text-rose-700 border-rose-200',
};
const STATUS_DOT = {
  'To Do': 'bg-slate-400', 'In Progress': 'bg-blue-500', 'In Review': 'bg-amber-500',
  Completed: 'bg-emerald-500', Blocked: 'bg-rose-500',
};

export default function TaskDetails({ taskId }) {
  const { navigate, role, user, showToast, activeProject, setActiveProject, myProjects, refreshProjects } = useApp();
  const taskIdRef = useRef(taskId);
  taskIdRef.current = taskId;
  const [comments, setComments] = useState([]);       // GET /api/tasks/<id>/comments/
  const [postingComment, setPostingComment] = useState(false);
  const [activity, setActivity] = useState([]);       // session log of real actions only
  const [tab, setTab] = useState('comments');
  const [commentText, setCommentText] = useState('');

  // ---- checklist (stored on Task.checklist JSON) --------------------------
  const [checklist, setChecklist] = useState([]);
  const [newStep, setNewStep] = useState('');
  const [savingSteps, setSavingSteps] = useState(false);

  // ---- dependencies (GET/POST/DELETE /api/task-dependencies/) -------------
  const [deps, setDeps] = useState([]);
  const [loadingDeps, setLoadingDeps] = useState(false);
  const [depPick, setDepPick] = useState('');
  const [addingDep, setAddingDep] = useState(false);

  // ---- attachments (GET/POST/DELETE /api/task-attachments/) ---------------
  const [attachments, setAttachments] = useState([]);
  const [loadingAtt, setLoadingAtt] = useState(false);
  const [uploading, setUploading] = useState(false);

  // ---- live tasks (Project Switcher aware) + selection --------------------
  const [tasks, setTasks] = useState([]);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [assignOpen, setAssignOpen] = useState(false);

  // ---- completion report modal (Review → Completed) + due date ------------
  const [completeOpen, setCompleteOpen] = useState(false);
  const [commitId, setCommitId] = useState('');
  const [reportSummary, setReportSummary] = useState('');
  const [reportFile, setReportFile] = useState(null);
  const [completing, setCompleting] = useState(false);
  const [savingDue, setSavingDue] = useState(false);

  // ---- progress + transfer (API wired; UI controls can be expanded) ------
  const [progressPct, setProgressPct] = useState(0);
  const [savingProgress, setSavingProgress] = useState(false);
  const [transferTo, setTransferTo] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [teamRoster, setTeamRoster] = useState([]); // GET /api/team/?project_id=

  const canUpdate = canUpdateTask(role); // false for Client ('View')
  const mayAssign = canAssignTask(role);  // Admin / Manager / Department Head
  const mayComplete = canCompleteTask(role); // Client is always excluded
  const mayDueDate = canChangeTaskDueDate(role); // Admin / Manager / Dept Head
  const mayTransfer = ['Admin', 'Manager', 'Department Head'].includes(role); // backend enforces 403
  const level = accessLevel('task', role);

  const doneSteps = checklist.filter((s) => s.done).length;

  const loadTasks = () => {
    setLoadingTasks(true);
    const q = activeProject?.id ? `?project=${activeProject.id}` : '';
    getRequest(`/tasks/${q}`)
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : rows.results || [];
        setTasks(list);
        setSelectedId((cur) => {
          const want = taskIdRef.current || cur;
          if (want && list.some((t) => t.id === want)) return want;
          return list[0]?.id || null;
        });
      })
      .catch(() => showToast('Could not load tasks'))
      .finally(() => setLoadingTasks(false));
  };

  useEffect(loadTasks, [activeProject?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Deep link /tasks/:taskId — select that task (fetch it when it sits
  // outside the current Project Switcher scope).
  useEffect(() => {
    if (!taskId) return;
    setSelectedId(taskId);
    if (!tasks.some((t) => t.id === taskId)) {
      getRequest(`/tasks/${taskId}/`)
        .then((row) => setTasks((list) => (list.some((t) => t.id === row.id) ? list : [row, ...list])))
        .catch(() => showToast('That task is not in your scope.'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  // Selecting a task keeps the URL in sync (/tasks/:taskId).
  const selectTask = (id) => {
    setSelectedId(id);
    if (id) navigate('task', id);
  };

  const selected = tasks.find((t) => t.id === selectedId) || null;

  // Stage + progress are derived from the task's real status in MySQL — the
  // row update after every PATCH re-derives them, so no local copy can drift.
  const stage = selected?.status || 'To Do';
  const progress = STATUS_PROGRESS[selected?.status] ?? 0;

  // Keep checklist/deps/attachments in sync with the selected task.
  useEffect(() => {
    setChecklist(Array.isArray(selected?.checklist) ? selected.checklist : []);
    setNewStep('');
    setProgressPct(Number(selected?.progress_pct || 0));
  }, [selected?.id, selected?.progress_pct]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDeps = (id) => {
    if (!id) { setDeps([]); return; }
    setLoadingDeps(true);
    getRequest(`/task-dependencies/?task=${id}`)
      .then((rows) => setDeps(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => setDeps([]))
      .finally(() => setLoadingDeps(false));
  };
  const loadAttachments = (id) => {
    if (!id) { setAttachments([]); return; }
    setLoadingAtt(true);
    getRequest(`/task-attachments/?task=${id}`)
      .then((rows) => setAttachments(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => setAttachments([]))
      .finally(() => setLoadingAtt(false));
  };

  useEffect(() => {
    loadDeps(selectedId);
    loadAttachments(selectedId);
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Roster for the transfer picker (internal staff only - /api/team/ excludes Clients).
  const scopeProjectId = selected?.project_id || activeProject?.id || null;
  useEffect(() => {
    if (!mayTransfer || !scopeProjectId) { setTeamRoster([]); return undefined; }
    let alive = true;
    getRequest(`/team/?project_id=${scopeProjectId}`)
      .then((rows) => { if (alive) setTeamRoster(Array.isArray(rows) ? rows : rows.results || []); })
      .catch(() => { if (alive) setTeamRoster([]); });
    return () => { alive = false; };
  }, [mayTransfer, scopeProjectId]);

  // PATCH /api/tasks/<id>/progress/ - persisted + written to task activity.
  const saveProgress = () => {
    if (!selectedId) return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(progressPct) || 0)));
    setSavingProgress(true);
    patchRequest(`/tasks/${selectedId}/progress/`, { progress_pct: pct })
      .then((updated) => {
        setTasks((rows) => rows.map((t) => (t.id === selectedId ? { ...t, ...updated } : t)));
        setProgressPct(Number(updated.progress_pct ?? pct));
        logActivity(`<strong>You</strong> set progress to <strong>${pct}%</strong>`);
        showToast(`Progress ${pct}%`);
      })
      .catch((err) => {
        setProgressPct(Number(selected?.progress_pct || 0));
        showToast(err?.message || 'Could not save progress');
      })
      .finally(() => setSavingProgress(false));
  };

  // PATCH /api/tasks/<id>/transfer/ - notifies old + new assignee.
  const doTransfer = () => {
    if (!selectedId || !transferTo) return;
    setTransferring(true);
    patchRequest(`/tasks/${selectedId}/transfer/`, { assignee: transferTo })
      .then((updated) => {
        setTasks((rows) => rows.map((t) => (t.id === selectedId ? { ...t, ...updated } : t)));
        const name = teamRoster.find((m) => m.id === transferTo)?.full_name || 'the new assignee';
        logActivity(`<strong>You</strong> transferred this task to <strong>${name}</strong>`);
        showToast(`Transferred to ${name}`);
        setTransferTo('');
        refreshProjects();
      })
      .catch((err) => showToast(err?.message || 'Could not transfer the task'))
      .finally(() => setTransferring(false));
  };

  const saveChecklist = (next) => {
    if (!selectedId) return;
    const prev = checklist;
    setChecklist(next);
    setSavingSteps(true);
    patchRequest(`/tasks/${selectedId}/`, { checklist: next })
      .then((updated) => {
        setTasks((rows) => rows.map((t) => (t.id === selectedId ? { ...t, ...updated } : t)));
        setChecklist(Array.isArray(updated.checklist) ? updated.checklist : next);
      })
      .catch((err) => {
        setChecklist(prev);
        showToast(err?.message || 'Could not save the checklist');
      })
      .finally(() => setSavingSteps(false));
  };

  const toggleStep = (idx) => {
    const next = checklist.map((s, i) => (i === idx ? { ...s, done: !s.done } : s));
    saveChecklist(next);
  };
  const addStep = (e) => {
    e.preventDefault();
    const text = newStep.trim();
    if (!text) return;
    saveChecklist([...checklist, { text, done: false }]);
    setNewStep('');
  };
  const removeStep = (idx) => {
    saveChecklist(checklist.filter((_, i) => i !== idx));
  };

  const addDependency = async (e) => {
    e.preventDefault();
    if (!depPick || !selectedId) return;
    setAddingDep(true);
    try {
      const created = await postRequest('/task-dependencies/', { task: selectedId, depends_on_task: depPick });
      setDeps((rows) => [...rows, created]);
      setDepPick('');
      showToast('Dependency added');
    } catch (err) {
      showToast(err?.message || 'Could not add the dependency');
    } finally {
      setAddingDep(false);
    }
  };
  const removeDependency = async (id) => {
    try {
      await deleteRequest(`/task-dependencies/${id}/`);
      setDeps((rows) => rows.filter((d) => d.id !== id));
    } catch (err) {
      showToast(err?.message || 'Could not remove the dependency');
    }
  };

  const uploadAttachment = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedId) return;
    if (file.size > 10 * 1024 * 1024) { showToast('Files are limited to 10 MB'); return; }
    const fd = new FormData();
    fd.append('task', selectedId);
    fd.append('file', file);
    setUploading(true);
    try {
      const created = await uploadRequest('/task-attachments/', fd);
      setAttachments((rows) => [created, ...rows]);
      showToast('File attached');
    } catch (err) {
      showToast(err?.message || 'Could not upload the file');
    } finally {
      setUploading(false);
    }
  };
  const removeAttachment = async (id) => {
    try {
      await deleteRequest(`/task-attachments/${id}/`);
      setAttachments((rows) => rows.filter((a) => a.id !== id));
    } catch (err) {
      showToast(err?.message || 'Could not remove the attachment');
    }
  };

  // Timeline maths from the task's real dates (created_at → due_date).
  const startISO = selected?.created_at ? selected.created_at.slice(0, 10) : '';
  const dueISO = selected?.due_date || '';
  const startDay = startISO ? new Date(`${startISO}T00:00:00`) : null;
  const dueDay = dueISO ? new Date(`${dueISO}T00:00:00`) : null;
  const todayDay = new Date();
  todayDay.setHours(0, 0, 0, 0);
  const daysBetween = (a, b) => Math.round((b - a) / 864e5);
  const durationDays = startDay && dueDay ? daysBetween(startDay, dueDay) : null;
  const remainingDays = dueDay ? daysBetween(todayDay, dueDay) : null;
  const elapsedPct = startDay && dueDay && dueDay > startDay
    ? Math.min(100, Math.max(0, Math.round((daysBetween(startDay, todayDay) / daysBetween(startDay, dueDay)) * 100)))
    : null;
  const dueTone = remainingDays === null
    ? { cls: 'bg-slate-100 text-slate-600 border-slate-200', label: 'No due date' }
    : remainingDays < 0
      ? { cls: 'bg-rose-50 text-rose-700 border-rose-200', label: 'Overdue' }
      : remainingDays <= 3
        ? { cls: 'bg-amber-50 text-amber-700 border-amber-200', label: 'Due soon' }
        : { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'On Track' };

  // ---- Comments: GET /api/tasks/<id>/comments/ (refetch on select, light poll)
  const loadComments = (id) => {
    if (!id) { setComments([]); return; }
    getRequest(`/tasks/${id}/comments/`)
      .then((rows) => setComments(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => { /* task view keeps working without the feed */ });
  };

  const loadActivity = (id) => {
    if (!id) { setActivity([]); return; }
    getRequest(`/tasks/${id}/activity/`)
      .then((rows) => setActivity(Array.isArray(rows) ? rows : rows.results || []))
      .catch(() => { /* keep page working */ });
  };

  useEffect(() => {
    loadComments(selectedId);
    loadActivity(selectedId);
    if (!selectedId) return undefined;
    const tick = () => { if (!document.hidden) { loadComments(selectedId); loadActivity(selectedId); } };
    const iv = setInterval(tick, 60000); // 1-minute silent background refresh
    const onVis = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVis); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const logActivity = (text, dot = '#715A5A') =>
    setActivity([{ text, dot }, ...activity]);

  // PATCH /api/tasks/<id>/ — status transitions (Completed goes via /complete/)
  const patchStatus = (next) => {
    if (!selectedId) return;
    patchRequest(`/tasks/${selectedId}/`, { status: next })
      .then((updated) => {
        setTasks((rows) => rows.map((t) => (t.id === selectedId ? { ...t, ...updated } : t)));
        logActivity(`<strong>You</strong> moved task to <strong>${next}</strong>`);
        showToast(`Task status: ${next}`);
        refreshProjects();
      })
      .catch((err) => showToast(err?.message || `Could not set status to ${next}`));
  };

  const handleStageClick = (s) => {
    if (s === 'Completed' && stage !== 'Completed') {
      if (!mayComplete) { showToast('Your role cannot complete tasks'); return; }
      setCompleteOpen(true);
      return;
    }
    patchStatus(s);
  };

  const primaryAction = () => {
    const next = NEXT_STAGE[stage];
    if (!next) { showToast(`No transition available from "${stage}"`); return; }
    if (next === 'Completed') {
      if (!mayComplete) { showToast('Your role cannot complete tasks'); return; }
      setCompleteOpen(true);
      return;
    }
    patchStatus(next);
  };

  const postComment = (e) => {
    e.preventDefault();
    const text = commentText.trim();
    if (!text || !selectedId || postingComment) return;
    setPostingComment(true);
    postRequest(`/tasks/${selectedId}/comments/`, { body: text })
      .then((created) => {
        setComments((rows) => [...rows, created]);
        setCommentText('');
        logActivity('<strong>You</strong> posted a comment');
        showToast('Comment posted');
      })
      .catch((err) => showToast(err?.message || 'Could not post the comment'))
      .finally(() => setPostingComment(false));
  };

  const picker = (
    <div className="space-y-5">
      {/* Task picker: real tasks with auto task_code (Project Switcher aware) */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
            <ListTodo className="w-4 h-4 text-[#715A5A]" />
            <span>Tasks{activeProject ? ` · ${activeProject.project_code}` : ''}</span>
            <span className="text-[11px] font-semibold text-[#44444E] bg-[#D3DAD9]/50 px-2 py-0.5 rounded-full">
              {tasks.length}
            </span>
          </h3>
          {mayAssign && (
            <button
              type="button" onClick={() => setAssignOpen(true)}
              title="Assign work (Admin, Manager, Department Head)"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white transition-colors"
            >
              <UserPlus className="w-3.5 h-3.5" /> Assign Task
            </button>
          )}
        </div>

        {loadingTasks ? (
          <p className="flex items-center gap-2 text-xs text-[#44444E] py-3">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading tasks…
          </p>
        ) : tasks.length ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {tasks.map((t) => {
              const on = t.id === selectedId;
              return (
                <button
                  key={t.id} type="button" onClick={() => selectTask(t.id)}
                  className={`text-left p-2.5 rounded-xl border transition-all ${
                    on ? 'border-[#715A5A] bg-[#715A5A]/8' : 'border-[#37353E]/12 hover:border-[#715A5A]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      onClick={(e) => { e.stopPropagation(); copyText(t.task_code, `Copied ${t.task_code}`, showToast); }}
                      title="Click to copy task code"
                      className="inline-flex items-center gap-1 font-mono text-[10px] font-bold bg-[#37353E] text-white px-1.5 py-0.5 rounded cursor-pointer"
                    >
                      {t.task_code} <Copy className="w-2.5 h-2.5 opacity-70" />
                    </span>
                    <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold border ${STATUS_PILL[t.status] || STATUS_PILL['To Do']}`}>
                      {t.status}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-[#37353E] mt-1.5 truncate">{t.title}</p>
                  <p className="text-[10px] text-[#44444E] truncate">
                    {t.assignee_name || 'Unassigned'} · {t.priority} priority
                    {t.due_date ? ` · due ${t.due_date}` : ''}
                  </p>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
            No tasks in scope{mayAssign ? ' — use Assign Task to create the first one.' : '.'}
          </p>
        )}
      </section>
    </div>
  );

  // Clean slate (0 tasks) — show the picker + an empty state, nothing else.
  if (!selected) {
    return (
      <div className="space-y-5">
        {picker}
        {!loadingTasks && (
          <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-8 sm:p-12 text-center space-y-3">
            <ListTodo className="w-8 h-8 mx-auto text-[#715A5A]/60" />
            <h3 className="text-sm font-bold text-[#37353E]">No task selected</h3>
            <p className="text-xs text-[#44444E] max-w-sm mx-auto leading-relaxed">
              {mayAssign
                ? 'No tasks yet — use Assign Task to create the first one. Tasks are stored in MySQL and appear here as soon as they are assigned.'
                : 'No tasks in your scope yet. Tasks appear here once they are assigned to you.'}
            </p>
          </section>
        )}

        {/* Assign Task modal — must mount here too (no task is selected yet) */}
        {assignOpen && (
          <AssignTaskModal
            defaultProjectId={activeProject?.id || myProjects[0]?.id || ''}
            onClose={() => setAssignOpen(false)}
            onCreated={(code) => { loadTasks(); showToast(`${code} assigned`); }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {picker}

      {/* Task header */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#44444E]">
              <button
                type="button"
                onClick={() => { if (selected?.project_id) setActiveProject(selected.project_id); navigate('project'); }}
                title={`Open ${selected.project_code || 'project'} in Project Details`}
                className="hover:text-[#715A5A] font-medium"
              >
                {selected.project_code || activeProject?.project_code || '—'}
              </button>
              <span>/</span>
              <button
                type="button"
                onClick={() => copyText(selected.task_code, `Copied ${selected.task_code}`, showToast)}
                className="inline-flex items-center gap-1 font-mono font-bold bg-[#37353E] text-white px-2 py-0.5 rounded-md"
              >
                <span>{selected.task_code}</span>
                <Copy className="w-3 h-3 opacity-80" />
              </button>
            </div>
            <h2 className="text-xl font-bold text-[#37353E]">{selected.title}</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border ${STATUS_PILL[stage] || STATUS_PILL['To Do']}`}>
              <span className={`w-2 h-2 rounded-full ${STATUS_DOT[stage] || 'bg-slate-400'}`} />
              <span>{stage}</span>
            </div>
            <select
              aria-label="Task Priority" value={selected.priority} disabled={!canUpdate}
              onChange={(e) => {
                const value = e.target.value;
                if (!selectedId || value === selected.priority) return;
                patchRequest(`/tasks/${selectedId}/`, { priority: value })
                  .then((updated) => {
                    setTasks((rows) => rows.map((t) => (t.id === selectedId ? { ...t, ...updated } : t)));
                    showToast(`Priority set to ${value}`);
                  })
                  .catch((err) => showToast(err?.message || 'Could not update the priority'));
              }}
              className="rounded-full border px-3 py-1.5 text-xs font-semibold cursor-pointer bg-orange-50 text-orange-700 border-orange-200 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              title="Edit the task priority"
            >
              {['Low', 'Medium', 'High', 'Critical'].map((p) => (
                <option key={p} value={p} className="bg-white text-[#37353E]">{p} Priority</option>
              ))}
            </select>
            {!canUpdate && (
              <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-[#D3DAD9]/60 text-[#44444E]" title={`Task access for ${role}`}>
                {level} — read only
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-3 border-t border-[#D3DAD9]/70 text-xs text-[#44444E]">
          <span>
            Assignee:{' '}
            {selected.assignee ? (
              <button
                type="button"
                onClick={() => navigate('team', selected.assignee)}
                title={`Open ${selected.assignee_name} in Team Details`}
                className="text-[#715A5A] hover:underline font-semibold"
              >
                {selected.assignee_name}
              </button>
            ) : (
              <strong className="text-[#37353E]">Unassigned</strong>
            )}
          </span>
          <span>Department: <strong className="text-[#37353E]">{selected.department_name || '—'}</strong></span>
          <span>Project: <strong className="text-[#715A5A]">{selected.project_code || activeProject?.project_code || '—'}</strong></span>
          {selected.milestone_title && (
            <span>Milestone: <strong className="text-[#37353E]">{selected.milestone_title}</strong></span>
          )}
        </div>
      </section>

      {/* Live task tracking */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#715A5A]" />
              <span>Live Task Tracking</span>
            </h3>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#715A5A]/15 text-[#715A5A]">{progress}% Complete</span>
          </div>
          {canUpdate ? (
            <button
              type="button" onClick={primaryAction}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-white bg-[#715A5A] hover:bg-[#5E4A4A] transition-colors"
            >
              <span>{NEXT_LABEL[stage]}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <span className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-[#D3DAD9]/50 text-[#44444E]">
              {level} access
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {TSK_STAGES.map((s, i) => {
            const idx = TSK_STAGES.indexOf(stage);
            const cls =
              i === idx
                ? 'border-[#715A5A] bg-[#715A5A] text-white font-bold'
                : i < idx
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 font-semibold'
                  : 'border-[#37353E]/15 bg-[#D3DAD9]/25 text-[#44444E] font-semibold';
            return (
              <button
                key={s} type="button" onClick={() => canUpdate && handleStageClick(s)} disabled={!canUpdate}
                className={`p-3 rounded-xl border text-left text-xs transition-all ${cls} ${!canUpdate ? 'cursor-not-allowed opacity-60' : ''}`}
              >
                {i + 1}. {s}
              </button>
            );
          })}
        </div>

        <ProgressBar pct={progress} h="h-2.5" />
      </section>

      {/* Row 1: description + checklist / timeline */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <section className="lg:col-span-8 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
          <h3 className="text-sm font-bold text-[#37353E]">Description &amp; Execution Checklist</h3>
          <p className="text-xs sm:text-sm text-[#44444E] leading-relaxed">
            {selected.description
              ? selected.description
              : <span className="italic text-[#44444E]/70">Not provided</span>}
          </p>
          <div className="pt-2 border-t border-[#D3DAD9]/60 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold uppercase tracking-wider text-[#44444E]">Execution Steps</span>
              <span className="text-[11px] text-[#44444E] flex items-center gap-2">
                {checklist.length ? `${doneSteps}/${checklist.length} done` : '0 steps'}
                {savingSteps && <Loader2 className="w-3 h-3 animate-spin text-[#715A5A]" />}
              </span>
            </div>

            {checklist.length ? (
              <ul className="space-y-1.5">
                {checklist.map((step, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={!!step.done}
                      disabled={!canUpdate}
                      onChange={() => toggleStep(i)}
                      className="mt-0.5 rounded border-[#37353E]/25 text-[#715A5A] focus:ring-[#715A5A]/30 disabled:opacity-60"
                    />
                    <span className={`flex-1 ${step.done ? 'line-through text-[#44444E]/60' : 'text-[#37353E]'}`}>{step.text}</span>
                    {canUpdate && (
                      <button type="button" onClick={() => removeStep(i)} className="text-[#44444E]/50 hover:text-rose-600 shrink-0" title="Remove step">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
                None added yet — no execution checklist has been recorded for this task.
              </p>
            )}

            {canUpdate && (
              <form onSubmit={addStep} className="flex gap-2 pt-1">
                <input
                  value={newStep} onChange={(e) => setNewStep(e.target.value)}
                  placeholder="Add a step…"
                  maxLength={300}
                  className="flex-1 rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
                />
                <button type="submit" disabled={!newStep.trim() || savingSteps} className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-50">
                  Add
                </button>
              </form>
            )}
          </div>
        </section>

        <section className="lg:col-span-4 bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#37353E]">Timeline</h3>
              <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${dueTone.cls}`}>{dueTone.label}</span>
            </div>
            <div className="space-y-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-[#44444E] mb-1">Start Date</label>
                <input
                  type="date" value={startISO} readOnly disabled
                  className="w-full rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 px-3 py-2 text-xs font-semibold text-[#44444E] opacity-70 disabled:cursor-not-allowed"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#44444E] mb-1">
                  Due Date {mayDueDate ? <span className="text-[#715A5A]">— click to edit</span> : ''}
                </label>
                {mayDueDate ? (
                  <div className="relative">
                    <input
                      type="date"
                      aria-label="Task due date"
                      value={selected.due_date || ''}
                      disabled={savingDue}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (!value || value === selected.due_date) return;
                        setSavingDue(true);
                        patchRequest(`/tasks/${selectedId}/due-date/`, { due_date: value })
                          .then((updated) => {
                            setTasks((rows) => rows.map((t) => (t.id === selectedId ? { ...t, ...updated } : t)));
                            logActivity(`<strong>You</strong> changed the due date to <strong>${value}</strong>`);
                            showToast('Task due date updated');
                          })
                          .catch((err) => showToast(err?.message || 'Could not update the due date'))
                          .finally(() => setSavingDue(false));
                      }}
                      className="w-full rounded-xl border border-[#715A5A]/40 bg-[#715A5A]/5 px-3 py-2 text-xs font-semibold text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30 cursor-pointer disabled:opacity-60"
                      title="Edit the task due date (Admin, Manager, Department Head)"
                    />
                    {savingDue && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A] absolute right-2.5 top-1/2 -translate-y-1/2" />
                    )}
                  </div>
                ) : (
                  <input
                    type="date" value={selected.due_date || ''} readOnly disabled
                    className="w-full rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 px-3 py-2 text-xs font-semibold text-[#44444E] disabled:cursor-not-allowed"
                  />
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-xl bg-[#D3DAD9]/25">
                <p className="text-[11px] text-[#44444E]">Duration</p>
                <p className="text-sm font-bold text-[#37353E]">{durationDays === null ? '—' : `${durationDays} days`}</p>
              </div>
              <div className="p-3 rounded-xl bg-[#D3DAD9]/25">
                <p className="text-[11px] text-[#44444E]">Remaining</p>
                <p className="text-sm font-bold text-[#715A5A]">
                  {remainingDays === null
                    ? '—'
                    : remainingDays > 0
                      ? `${remainingDays} days left`
                      : remainingDays === 0
                        ? 'Due today'
                        : `Overdue by ${-remainingDays} days`}
                </p>
              </div>
            </div>
          </div>
          <div className="space-y-1.5 pt-3 border-t border-[#D3DAD9]/60">
            <div className="flex justify-between text-xs">
              <span className="text-[#44444E]">Time Elapsed</span>
              <strong>{elapsedPct === null ? '—' : `${elapsedPct}%`}</strong>
            </div>
            {elapsedPct !== null && <ProgressBar pct={elapsedPct} color="#37353E" h="h-2" />}
          </div>
        </section>
      </div>

      {/* Progress + assignment (transfer) */}
      {(canUpdate || mayTransfer) && (
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Manual progress - PATCH /api/tasks/<id>/progress/ */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#37353E]">Task Progress</h3>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#715A5A]/10 text-[#715A5A]">
                  {Math.round(progressPct)}%
                </span>
              </div>
              <input
                type="range" min="0" max="100" step="5"
                value={progressPct}
                disabled={!canUpdate || savingProgress}
                onChange={(e) => setProgressPct(Number(e.target.value))}
                className="w-full accent-[#715A5A] disabled:opacity-60"
                aria-label="Task progress percentage"
              />
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-[#44444E]">
                  Saved value: <strong>{Number(selected?.progress_pct || 0)}%</strong>
                  {savingProgress && <Loader2 className="w-3 h-3 animate-spin inline ml-1 text-[#715A5A]" />}
                </p>
                {canUpdate && (
                  <button
                    type="button"
                    onClick={saveProgress}
                    disabled={savingProgress || Number(progressPct) === Number(selected?.progress_pct || 0)}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#37353E] text-white hover:bg-[#2C2A33] disabled:opacity-50"
                  >
                    Save progress
                  </button>
                )}
              </div>
            </div>

            {/* Transfer - PATCH /api/tasks/<id>/transfer/ (Admin / Manager / Dept Head) */}
            {mayTransfer && (
              <div className="space-y-2.5 lg:border-l lg:border-[#D3DAD9]/70 lg:pl-6">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
                    <UserPlus className="w-4 h-4 text-[#715A5A]" /> Transfer Task
                  </h3>
                  <span className="text-[11px] text-[#44444E]">
                    Assigned:{' '}
                    {selected.assignee ? (
                      <button
                        type="button"
                        onClick={() => navigate('team', selected.assignee)}
                        title={`Open ${selected.assignee_name} in Team Details`}
                        className="font-semibold text-[#715A5A] hover:underline"
                      >
                        {selected.assignee_name}
                      </button>
                    ) : (
                      <strong>Unassigned</strong>
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={transferTo}
                    onChange={(e) => setTransferTo(e.target.value)}
                    disabled={transferring}
                    className="flex-1 min-w-[180px] rounded-xl border border-[#37353E]/15 bg-white px-3 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30 disabled:opacity-60"
                  >
                    <option value="">Select a teammate…</option>
                    {teamRoster
                      .filter((m) => m.id !== selected?.assignee)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.full_name} ({m.role_name || m.role})
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    onClick={doTransfer}
                    disabled={!transferTo || transferring}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-50"
                  >
                    {transferring ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRight className="w-3.5 h-3.5" />}
                    Transfer
                  </button>
                </div>
                <p className="text-[10px] text-[#44444E]">
                  Notifies the previous and new assignee; recorded in the task activity log.
                </p>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Row 2: dependencies + attachments */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
        <section id="tsk-deps" className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <Link2 className="w-4 h-4 text-[#715A5A]" /> Dependencies
            </h3>
            <span className="text-[11px] text-[#44444E]">{deps.length}</span>
          </div>

          {loadingDeps ? (
            <p className="text-xs text-[#44444E] flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading…</p>
          ) : deps.length ? (
            <ul className="space-y-2">
              {deps.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 text-xs border border-[#37353E]/10 rounded-xl px-3 py-2 hover:border-[#715A5A]/40 transition-colors">
                  <button
                    type="button"
                    onClick={() => navigate('task', d.depends_on_task)}
                    title={`Open ${d.depends_on_code} in Task Details`}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="font-mono text-[10px] text-[#715A5A] font-bold">{d.depends_on_code}</p>
                    <p className="text-[#37353E] truncate">{d.depends_on_title}</p>
                  </button>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_PILL[d.depends_on_status] || STATUS_PILL['To Do']}`}>{d.depends_on_status}</span>
                    {canUpdate && (
                      <button type="button" onClick={() => removeDependency(d.id)} className="text-[#44444E]/50 hover:text-rose-600" title="Remove dependency">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
              None added yet — this task has no dependencies recorded.
            </p>
          )}

          {canUpdate && (
            <form onSubmit={addDependency} className="flex gap-2 pt-1">
              <select
                value={depPick} onChange={(e) => setDepPick(e.target.value)}
                className="flex-1 rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
              >
                <option value="">Add a dependency…</option>
                {tasks
                  .filter((t) => t.id !== selectedId && !deps.some((d) => d.depends_on_task === t.id))
                  .map((t) => <option key={t.id} value={t.id}>{t.task_code} — {t.title}</option>)}
              </select>
              <button type="submit" disabled={!depPick || addingDep} className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-50">
                {addingDep ? 'Adding…' : 'Add'}
              </button>
            </form>
          )}
        </section>

        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#37353E] flex items-center gap-2">
              <Paperclip className="w-4 h-4 text-[#715A5A]" /> Attachments
            </h3>
            <span className="text-[11px] text-[#44444E]">{attachments.length}</span>
          </div>

          {loadingAtt ? (
            <p className="text-xs text-[#44444E] flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading…</p>
          ) : attachments.length ? (
            <ul className="space-y-2">
              {attachments.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 text-xs border border-[#37353E]/10 rounded-xl px-3 py-2">
                  <div className="min-w-0">
                    <a href={mediaUrl(a.file)} target="_blank" rel="noreferrer" className="font-semibold text-[#715A5A] hover:underline truncate block">
                      {a.original_name || 'File'}
                    </a>
                    <p className="text-[10px] text-[#44444E]">
                      {a.uploaded_by_name ? `${a.uploaded_by_name} · ` : ''}{a.size_bytes ? `${Math.max(1, Math.round(a.size_bytes / 1024))} KB` : ''}
                    </p>
                  </div>
                  {canUpdate && (
                    <button type="button" onClick={() => removeAttachment(a.id)} className="text-[#44444E]/50 hover:text-rose-600 shrink-0" title="Remove attachment">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
              None added yet — no files have been attached to this task.
            </p>
          )}

          {canUpdate && (
            <label className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border border-dashed border-[#715A5A]/40 text-[#715A5A] hover:bg-[#715A5A]/5 cursor-pointer w-fit ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{uploading ? 'Uploading…' : 'Attach file'}</span>
              <input type="file" className="hidden" onChange={uploadAttachment} disabled={uploading} />
            </label>
          )}
        </section>
      </div>

      {/* Row 3: comments / activity tabs */}
      <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm overflow-hidden">
        <div className="flex items-center gap-2 px-5 pt-3 border-b border-[#D3DAD9]/70">
          <button
            type="button" onClick={() => setTab('comments')}
            className={`px-3 pb-2.5 text-xs border-b-2 ${
              tab === 'comments' ? 'font-bold text-[#715A5A] border-[#715A5A]' : 'font-semibold text-[#44444E] border-transparent'
            }`}
          >
            Comments ({comments.length})
          </button>
          <button
            type="button" onClick={() => setTab('activity')}
            className={`px-3 pb-2.5 text-xs border-b-2 ${
              tab === 'activity' ? 'font-bold text-[#715A5A] border-[#715A5A]' : 'font-semibold text-[#44444E] border-transparent'
            }`}
          >
            Activity History ({activity.length})
          </button>
        </div>

        {tab === 'comments' ? (
          <div className="p-5 space-y-4">
            <div className="space-y-3 text-xs sm:text-sm">
              {comments.map((c) => {
                const mine = user && c.author === user.id;
                return (
                  <div
                    key={c.id}
                    className={`p-3 rounded-xl border ${
                      mine ? 'bg-[#715A5A]/10 border-[#715A5A]/25' : 'bg-[#D3DAD9]/25 border-[#37353E]/10'
                    }`}
                  >
                    <p className="font-bold text-[#37353E] text-xs">
                      {c.author_name || 'Unknown'}{' '}
                      {c.author_role && (
                        <span className="font-normal text-[10px] bg-[#D3DAD9]/70 px-1.5 py-0.5 rounded-full ml-1">{c.author_role}</span>
                      )}
                      <span className="font-normal text-[#44444E] ml-1" title={new Date(c.created_at).toLocaleString()}>
                        {relTime(c.created_at)}
                      </span>
                    </p>
                    <p className={`${mine ? 'text-[#37353E]' : 'text-[#44444E]'} mt-1 whitespace-pre-wrap`}>{c.body}</p>
                  </div>
                );
              })}
              {!comments.length && (
                <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-3">
                  No comments yet — start the discussion below.
                </p>
              )}
            </div>
            {canUpdate ? (
              <form onSubmit={postComment} className="flex gap-2">
                <input
                  value={commentText} onChange={(e) => setCommentText(e.target.value)} required
                  placeholder="Add a comment or status update..."
                  className="flex-1 rounded-xl border border-[#37353E]/15 px-3.5 py-2 text-xs text-[#37353E] focus:outline-none focus:ring-2 focus:ring-[#715A5A]/40"
                />
                <button
                  type="submit" disabled={postingComment || !selectedId}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  {postingComment && <Loader2 className="w-3 h-3 animate-spin" />}
                  {postingComment ? 'Posting…' : 'Post'}
                </button>
              </form>
            ) : (
              <p className="text-xs text-[#44444E] bg-[#D3DAD9]/30 border border-[#37353E]/10 rounded-xl px-3.5 py-2.5">
                {role} has <strong>{level}</strong> access on Task Details — commenting is disabled.
              </p>
            )}
          </div>
        ) : (
          <div className="p-5">
            {activity.length ? (
              <ul className="space-y-2.5 text-xs text-[#44444E]">
                {activity.map((a, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: a.dot }} />
                    <span dangerouslySetInnerHTML={{ __html: a.text }} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
                No activity recorded yet — actions you take in this session appear here.
              </p>
            )}
          </div>
        )}
      </section>

      {/* Assign Task modal (Admin / Manager / Department Head) */}
      {assignOpen && (
        <AssignTaskModal
          defaultProjectId={activeProject?.id || myProjects[0]?.id || ''}
          onClose={() => setAssignOpen(false)}
          onCreated={(code) => { loadTasks(); showToast(`${code} assigned`); }}
        />
      )}

      {/* Completion report modal — mandatory before Completed */}
      {completeOpen && selected && (
        <CompleteReportModal
          task={selected}
          onClose={() => setCompleteOpen(false)}
          onCompleted={(updated, report) => {
            setTasks((rows) => rows.map((t) => (t.id === selected.id ? { ...t, ...updated } : t)));
            setCompleteOpen(false);
            logActivity(`<strong>You</strong> completed the task (commit <span class="font-mono">${report.git_commit_id}</span>)`);
            showToast(`${updated.task_code || 'Task'} marked Completed`);
            refreshProjects();
            loadComments(selected.id);
          }}
        />
      )}
    </div>
  );
}

// =========================================================
// Completion report — POST /api/tasks/<id>/complete/
// Requires a valid Git Commit ID (7–40 hex chars) + a
// summary of at least 10 characters before Completed.
// =========================================================
const COMMIT_RE = /^[0-9a-fA-F]{7,40}$/;

function CompleteReportModal({ task, onClose, onCompleted }) {
  const { showToast } = useApp();
  const [gitCommit, setGitCommit] = useState('');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState([]);

  const commitOk = COMMIT_RE.test(gitCommit.trim());
  const summaryOk = summary.trim().length >= 10;

  const submit = async (e) => {
    e.preventDefault();
    setErrors([]);
    if (!commitOk) {
      setErrors(['Git Commit ID must be a hexadecimal SHA of 7–40 characters (e.g. a1b2c3d).']);
      return;
    }
    if (!summaryOk) {
      setErrors(['Completion report must be at least 10 characters.']);
      return;
    }
    setBusy(true);
    try {
      const data = await postRequest(`/tasks/${task.id}/complete/`, {
        git_commit_id: gitCommit.trim(),
        report_summary: summary.trim(),
      });
      onCompleted(data, data.completion_report || {});
    } catch (err) {
      const body = err?.data;
      if (body && typeof body === 'object') {
        const msgs = [];
        Object.entries(body).forEach(([k, v]) => {
          const vals = Array.isArray(v) ? v : [v];
          vals.forEach((m) => msgs.push(`${k === 'non_field_errors' || k === 'detail' ? '' : k + ': '}${m}`));
        });
        setErrors(msgs.length ? msgs : ['Could not submit the completion report.']);
      } else {
        setErrors([err?.message || 'Request failed']);
      }
      setBusy(false);
    }
  };

  const inputCls = 'w-full rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs bg-white font-mono focus:outline-none focus:border-[#715A5A]';

  return (
    <div className="fixed inset-0 z-50 bg-[#37353E]/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-[#37353E]/15 shadow-2xl w-full max-w-md overflow-hidden">
        <div className="px-5 py-3.5 bg-[#44444E] text-white flex items-center justify-between">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <GitCommitHorizontal className="w-4 h-4 text-[#D3DAD9]" /> Completion Report
          </h3>
          <button type="button" onClick={onClose} className="p-1 rounded-lg hover:bg-white/10" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={submit} className="p-5 space-y-3.5 text-xs">
          <div className="p-3 rounded-xl bg-[#D3DAD9]/30 border border-[#37353E]/10">
            <p className="font-mono text-[10px] font-bold text-[#44444E]">{task.task_code}</p>
            <p className="font-bold text-[#37353E] mt-0.5">{task.title}</p>
            <p className="text-[11px] text-[#44444E] mt-1">
              A completion report with your Git Commit ID is mandatory before this task can be marked Completed.
            </p>
          </div>

          {errors.length > 0 && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 space-y-1">
              <p className="font-bold flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" /> Could not complete</p>
              {errors.map((m, i) => <p key={i} className="text-[11px]">• {m}</p>)}
            </div>
          )}

          <label className="block">
            <span className="block font-semibold text-[#37353E] mb-1">Git Commit ID *</span>
            <div className="relative">
              <GitCommitHorizontal className="w-3.5 h-3.5 text-[#44444E] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text" required maxLength={40} placeholder="e.g. a1b2c3d or 9f4e2b81c7a6d5e3f2a1b0c9d8e7f6a5b4c3d2e1"
                value={gitCommit} onChange={(e) => setGitCommit(e.target.value)}
                className={`${inputCls} pl-8 ${gitCommit && !commitOk ? 'border-rose-300' : ''}`}
              />
            </div>
            <span className={`block mt-0.5 text-[10px] ${gitCommit && !commitOk ? 'text-rose-600 font-semibold' : 'text-[#44444E]/70'}`}>
              {gitCommit && !commitOk
                ? 'Must be 7–40 hexadecimal characters (0-9, a-f).'
                : '7–40 character hexadecimal SHA of the final commit.'}
            </span>
          </label>

          <label className="block">
            <span className="block font-semibold text-[#37353E] mb-1">Completion Report *</span>
            <textarea
              rows={4} required minLength={10} placeholder="What was delivered, how it was verified, and any follow-ups…"
              value={summary} onChange={(e) => setSummary(e.target.value)}
              className="w-full rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs bg-white focus:outline-none focus:border-[#715A5A]"
            />
            <span className={`block mt-0.5 text-[10px] ${summary && !summaryOk ? 'text-rose-600 font-semibold' : 'text-[#44444E]/70'}`}>
              {summary && !summaryOk ? 'At least 10 characters.' : `${summary.trim().length}/10 minimum characters.`}
            </span>
          </label>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button" onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-[#37353E]/15 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit" disabled={busy || !commitOk || !summaryOk}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              {busy ? 'Submitting…' : 'Submit & Mark Completed'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// =========================================================
// Assign Task — POST /api/tasks/ (auto task_code on save)
// =========================================================
function AssignTaskModal({ defaultProjectId, onClose, onCreated }) {
  const { showToast } = useApp();
  const [users, setUsers] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState([]);
  const [form, setForm] = useState({
    project: defaultProjectId, title: '', description: '',
    priority: 'Medium', due_date: '', assignee: '', department: '',
  });

  useEffect(() => {
    let alive = true;
    Promise.all([getRequest('/users/'), getRequest('/departments/')])
      .then(([u, d]) => {
        if (!alive) return;
        // eligible assignees: internal staff, active accounts only (backend
        // re-validates: Clients / deactivated users -> 400)
        setUsers((Array.isArray(u) ? u : u.results || [])
          .filter((x) => (x.role_name || x.role) !== 'Client' && x.is_active !== false));
        setDepartments(Array.isArray(d) ? d : d.results || []);
      })
      .catch(() => { if (alive) showToast('Could not load form data'); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    try {
      const payload = {
        project: form.project,            // UUID — accounts/projects id
        title: form.title.trim(),
        description: form.description.trim(),
        priority: form.priority,
        status: 'To Do',                  // valid Task.Status choice (model default)
        due_date: form.due_date || null,
        assignee: form.assignee || null,  // UUID — accounts_user id
        department: form.department || null, // UUID — accounts_department id
      };
      const created = await postRequest('/tasks/', payload);
      onCreated(created.task_code || 'Task');
      onClose();
    } catch (err) {
      const data = err?.data;
      if (data && typeof data === 'object') {
        const msgs = [];
        Object.entries(data).forEach(([k, v]) => {
          const vals = Array.isArray(v) ? v : [v];
          vals.forEach((m) => msgs.push(`${k === 'non_field_errors' ? '' : k + ': '}${m}`));
        });
        setErrors(msgs.length ? msgs : ['Validation failed.']);
      } else {
        setErrors([err?.message || 'Request failed']);
      }
    } finally {
      setBusy(false);
    }
  };

  const inputCls = 'w-full rounded-xl border border-[#37353E]/15 px-3 py-2 text-xs bg-white focus:outline-none focus:border-[#715A5A]';

  return (
    <div className="fixed inset-0 z-50 bg-[#37353E]/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-[#37353E]/15 shadow-2xl w-full max-w-lg overflow-hidden">
        <div className="px-5 py-3.5 bg-[#44444E] text-white flex items-center justify-between">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <UserPlus className="w-4 h-4" /> Assign Task
          </h3>
          <button type="button" onClick={onClose} className="p-1 rounded-lg hover:bg-white/10" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={submit} className="p-5 space-y-3 text-xs max-h-[70vh] overflow-y-auto">
          {errors.length > 0 && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 space-y-1">
              <p className="font-bold flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" /> Could not assign</p>
              {errors.map((m, i) => <p key={i} className="text-[11px]">• {m}</p>)}
            </div>
          )}

          <label className="block">
            <span className="block font-semibold text-[#37353E] mb-1">Task Title *</span>
            <input
              type="text" required placeholder="e.g., Implement login API"
              value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })}
              className={inputCls}
            />
            <span className="block mt-0.5 text-[10px] text-[#44444E]/70">
              A task code (AZ-TSK-…) is generated automatically on save.
            </span>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="block font-semibold text-[#37353E] mb-1">Project *</span>
              <select
                required value={form.project}
                onChange={(e) => setForm({ ...form, project: e.target.value })}
                className={inputCls}
              >
                <option value="">Select…</option>
                <ProjectOptions />
              </select>
            </label>
            <label className="block">
              <span className="block font-semibold text-[#37353E] mb-1">Priority</span>
              <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className={inputCls}>
                {['Low', 'Medium', 'High', 'Critical'].map((p) => <option key={p}>{p}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="block font-semibold text-[#37353E] mb-1">Assignee</span>
              <select
                value={form.assignee}
                onChange={(e) => {
                  const u = users.find((x) => x.id === e.target.value);
                  setForm((f) => ({
                    ...f,
                    assignee: e.target.value,
                    // default Department to the assignee's own (a valid department_id)
                    department: f.department || (u && u.department) || '',
                  }));
                }}
                className={inputCls}
              >
                <option value="">Unassigned…</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.full_name} · {u.role_name || u.role}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="block font-semibold text-[#37353E] mb-1">Department</span>
              <select value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} className={inputCls}>
                <option value="">—</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
          </div>

          <label className="block">
            <span className="block font-semibold text-[#37353E] mb-1">Due Date</span>
            <input
              type="date" value={form.due_date}
              onChange={(e) => setForm({ ...form, due_date: e.target.value })}
              className={inputCls}
            />
          </label>

          <label className="block">
            <span className="block font-semibold text-[#37353E] mb-1">Description</span>
            <textarea
              rows={3} placeholder="What needs to be done?"
              value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
              className={inputCls}
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button" onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-[#37353E]/15 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit" disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              {busy ? 'Assigning…' : 'Assign Task'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** <option> list of the caller's in-scope projects (from /my-projects/). */
function ProjectOptions() {
  const { myProjects } = useApp();
  return myProjects.map((p) => (
    <option key={p.id} value={p.id}>{p.project_code} — {p.name}</option>
  ));
}
