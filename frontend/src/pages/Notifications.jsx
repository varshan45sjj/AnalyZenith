import { useMemo, useState } from 'react';
import { Search, SlidersHorizontal } from 'lucide-react';
import { useApp } from '../ui';

export default function Notifications({ notifs, onToggleRead, onMarkAll, onOpenTarget, openPrefs }) {
  const { role, activeProject } = useApp();
  const [status, setStatus] = useState('All');
  const [cat, setCat] = useState('All');
  const [query, setQuery] = useState('');

  const categories = useMemo(() => ['All', ...new Set(notifs.map((n) => n.cat))], [notifs]);
  const unread = notifs.filter((n) => !n.read).length;

  const filtered = notifs.filter((n) => {
    const ms = status === 'All' || (status === 'Unread' ? !n.read : n.read);
    const mc = cat === 'All' || n.cat === cat;
    const q = query.trim().toLowerCase();
    const mq = !q || n.title.toLowerCase().includes(q) || n.msg.toLowerCase().includes(q);
    return ms && mc && mq;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#37353E] flex items-center gap-2">
            {role} Notifications Center
            {activeProject && (
              <span className="font-mono text-[11px] font-bold bg-[#715A5A] text-white px-2 py-0.5 rounded-md">
                {activeProject.project_code}
              </span>
            )}
          </h2>
          <p className="text-xs text-[#44444E]">
            {activeProject
              ? `Project-scope alerts for ${activeProject.name} — switch scope in the top bar.`
              : 'Role-filtered alerts with direct links to projects, tasks, and budgets.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button" onClick={onMarkAll}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-[#37353E] border border-[#37353E]/15 hover:bg-slate-50"
          >
            Mark All as Read
          </button>
          <button
            type="button" onClick={openPrefs}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#715A5A] hover:bg-[#5E4A4A] text-white inline-flex items-center gap-1.5"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> Preferences
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Filter sidebar */}
        <aside className="lg:col-span-3 space-y-4">
          <div className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-4 space-y-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Inbox Status</p>
            <div className="space-y-1">
              {['All', 'Unread', 'Read'].map((st) => {
                const count = st === 'All' ? notifs.length : st === 'Unread' ? unread : notifs.length - unread;
                return (
                  <button
                    key={st} type="button" onClick={() => setStatus(st)}
                    className={`w-full flex justify-between px-3 py-2 rounded-xl text-xs font-semibold ${
                      status === st ? 'bg-[#37353E] text-white' : 'text-[#44444E] hover:bg-[#D3DAD9]/40'
                    }`}
                  >
                    <span>{st}</span>
                    <span>{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-4 space-y-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Categories</p>
            <div className="space-y-1">
              {categories.map((c) => (
                <button
                  key={c} type="button" onClick={() => setCat(c)}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs font-semibold truncate ${
                    cat === c ? 'bg-[#715A5A] text-white' : 'text-[#44444E] hover:bg-[#D3DAD9]/40'
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Feed */}
        <section className="lg:col-span-9 space-y-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#44444E] absolute left-4 top-1/2 -translate-y-1/2" />
            <input
              type="text" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Search notification title, message, or ID..."
              className="w-full rounded-2xl border border-[#37353E]/15 bg-white pl-10 pr-4 py-2.5 text-xs text-[#37353E] shadow-sm focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
            />
          </div>

          <div className="space-y-3">
            {filtered.map((n) => (
              <article
                key={n.id}
                className={`rounded-2xl border p-4 transition-all ${
                  n.read ? 'bg-white border-[#37353E]/15' : 'bg-white border-[#715A5A] ring-1 ring-[#715A5A]/20'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] mb-1.5">
                  <div className="flex items-center gap-2">
                    {!n.read && <span className="w-2 h-2 rounded-full bg-[#715A5A]" />}
                    <span className="font-bold text-[#715A5A]">{n.cat}</span>
                  </div>
                  <span className="text-[#44444E]">{n.time}</span>
                </div>
                <h4 className="text-sm font-bold text-[#37353E]">{n.title}</h4>
                <p className="text-xs text-[#44444E] mt-1">{n.msg}</p>
                <div className="mt-3 pt-2.5 border-t border-[#D3DAD9]/70 flex items-center justify-between gap-2">
                  <button
                    type="button" onClick={() => onOpenTarget(n)}
                    className="text-xs font-bold text-[#715A5A] hover:underline"
                  >
                    {n.link} →
                  </button>
                  <button
                    type="button" onClick={() => onToggleRead(n.id)}
                    className="text-xs font-semibold text-[#44444E] hover:text-[#37353E]"
                  >
                    {n.read ? 'Mark unread' : 'Mark as read'}
                  </button>
                </div>
              </article>
            ))}
            {!filtered.length && (
              <div className="bg-white rounded-2xl border border-[#37353E]/15 p-8 text-center text-xs text-[#44444E]">
                You are all caught up.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
