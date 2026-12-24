import { useEffect, useState } from 'react';
import {
  KeyRound, Eye, EyeOff, Mail, BadgeCheck, Building2, ShieldCheck, User, Save,
  Loader2, Camera, Trash2, Bell, Moon, Video, RefreshCw, Check,
} from 'lucide-react';
import { useApp } from '../ui';
import { accessTone, accessLevel } from '../access';
import { getRequest, patchRequest, deleteRequest, uploadRequest, ApiError } from '../api';
import Avatar from '../Avatar';
import { useLiveSync } from '../realtime';

// =========================================================
// Settings — available to EVERY role (ACCESS_MATRIX.settings
// = 'Own Account' for all).
//   1. Profile        — identity + profile photo (item 6)
//   2. Live status    — Available / Busy / On Leave / In Meeting (item 6)
//   3. Notifications  — Quiet Hours, Auto-DND while in a meeting and the
//                       role-based event toggles (accounts_userpreferences,
//                       GET/PATCH /api/accounts/me/settings/ — item 6)
//   4. Security       — self-service password change
// =========================================================

const inputCls =
  'w-full rounded-lg border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30';

// accounts_user.availability — the same four values the backend validates.
const STATUS_OPTIONS = [
  { id: 'Available', dot: 'bg-emerald-500', hint: 'Ready for new work' },
  { id: 'Busy', dot: 'bg-amber-500', hint: 'Heads-down — interruptions limited' },
  { id: 'On Leave', dot: 'bg-rose-500', hint: 'Away — no delivery expected' },
  { id: 'In Meeting', dot: 'bg-violet-500', hint: 'Auto-DND applies: non-critical alerts are held' },
];

function errText(err) {
  if (!(err instanceof ApiError) && !err?.message) return 'Request failed';
  const body = err?.data;
  if (body && typeof body === 'object') {
    const msgs = [];
    Object.entries(body).forEach(([k, v]) => {
      (Array.isArray(v) ? v : [v]).forEach((m) =>
        msgs.push(`${k === 'non_field_errors' || k === 'detail' ? '' : `${k}: `}${m}`));
    });
    if (msgs.length) return msgs.join(' · ');
  }
  return err.message || 'Request failed';
}

function PasswordField({ label, value, onChange, autoComplete }) {
  const [show, setShow] = useState(false);
  return (
    <label className="block space-y-1.5">
      <span className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">{label}</span>
      <span className="relative block">
        <input
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          className={`${inputCls} pr-9`}
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-label={show ? `Hide ${label}` : `Show ${label}`}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#44444E]/60 hover:text-[#37353E]"
        >
          {show ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
        </button>
      </span>
    </label>
  );
}

/** On/off row used by Quiet Hours, DND and every event toggle. */
function ToggleRow({ checked, onChange, title, hint, disabled }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-[#37353E]">{title}</p>
        {hint && <p className="text-[11px] text-[#44444E] leading-snug">{hint}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={!!checked}
        aria-label={title}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative shrink-0 rounded-full transition-colors disabled:opacity-60 ${checked ? 'bg-[#715A5A]' : 'bg-[#D3DAD9]'}`}
        style={{ width: 40, height: 22 }}
      >
        <span
          className="absolute top-0.5 rounded-full bg-white shadow transition-all"
          style={{ width: 16, height: 16, left: checked ? 22 : 3, top: 3 }}
        />
      </button>
    </div>
  );
}

export default function Settings() {
  const { user, role, showToast, updateUser } = useApp();
  const level = accessLevel('settings', role);

  // ---- password change (unchanged behaviour) ----
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // ---- item 6: preferences (GET/PATCH /api/accounts/me/settings/) --------
  const [prefs, setPrefs] = useState(null);
  const [loadingPrefs, setLoadingPrefs] = useState(true);
  const [prefsError, setPrefsError] = useState('');
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);

  const loadPrefs = () => {
    getRequest('/accounts/me/settings/')
      .then((p) => { setPrefs(p); setPrefsError(''); })
      .catch((err) => setPrefsError(errText(err)))
      .finally(() => setLoadingPrefs(false));
  };
  useEffect(() => { loadPrefs(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Admin-side role/availability changes refresh this page in place.
  useLiveSync(['user'], loadPrefs);

  const patchLocal = (key, value) => setPrefs((p) => (p ? { ...p, [key]: value } : p));

  // One PATCH for the notification block (quiet hours + DND + event toggles).
  const savePrefs = async () => {
    if (!prefs) return;
    setSavingPrefs(true);
    setPrefsError('');
    try {
      const payload = {
        quiet_hours_enabled: !!prefs.quiet_hours_enabled,
        quiet_hours_start: prefs.quiet_hours_start || '22:00',
        quiet_hours_end: prefs.quiet_hours_end || '07:00',
        dnd_in_meeting: !!prefs.dnd_in_meeting,
        event_preferences: prefs.event_preferences || {},
      };
      const saved = await patchRequest('/accounts/me/settings/', payload);
      setPrefs(saved);
      if ('availability' in saved) updateUser({ availability: saved.availability });
      showToast('Notification settings saved.');
    } catch (err) {
      setPrefsError(errText(err));
    } finally {
      setSavingPrefs(false);
    }
  };

  // Live status switcher — optimistic, then confirmed by the server.
  const setAvailability = (value) => {
    if (!prefs || statusBusy || value === prefs.availability) return;
    const previous = prefs.availability;
    patchLocal('availability', value);
    setStatusBusy(true);
    setPrefsError('');
    patchRequest('/accounts/me/settings/', { availability: value })
      .then((saved) => {
        setPrefs(saved);
        updateUser({ availability: saved.availability });
        showToast(`Live status: ${value}`);
      })
      .catch((err) => {
        patchLocal('availability', previous);
        setPrefsError(errText(err));
      })
      .finally(() => setStatusBusy(false));
  };

  // ---- profile photo (multipart POST / DELETE) ----------------------------
  const uploadAvatar = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { showToast('Profile images are limited to 2 MB.', 'error'); return; }
    const fd = new FormData();
    fd.append('avatar', file);
    setAvatarBusy(true);
    uploadRequest('/accounts/me/avatar/', fd)
      .then((res) => {
        updateUser({ avatar_url: res.avatar_url });
        patchLocal('avatar_url', res.avatar_url);
        showToast('Profile photo updated.');
      })
      .catch((err) => showToast(errText(err), 'error'))
      .finally(() => setAvatarBusy(false));
  };

  const removeAvatar = () => {
    if (avatarBusy) return;
    setAvatarBusy(true);
    deleteRequest('/accounts/me/avatar/')
      .then((res) => {
        updateUser({ avatar_url: res.avatar_url });
        patchLocal('avatar_url', res.avatar_url);
        showToast('Profile photo removed.');
      })
      .catch((err) => showToast(errText(err), 'error'))
      .finally(() => setAvatarBusy(false));
  };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!current || !next || !confirm) {
      setError('All three fields are required.');
      return;
    }
    if (next.length < 8 || next.length > 128) {
      setError('New password must be 8–128 characters.');
      return;
    }
    if (next !== confirm) {
      setError('New password and confirmation do not match.');
      return;
    }
    if (next === current) {
      setError('New password must differ from the current one.');
      return;
    }
    setBusy(true);
    try {
      await patchRequest('/accounts/me/password/', {
        current_password: current,
        new_password: next,
      });
      setCurrent(''); setNext(''); setConfirm('');
      showToast('Password updated — you stay signed in.');
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const avatarUrl = prefs?.avatar_url ?? user?.avatar_url ?? null;
  const status = prefs?.availability || user?.availability || 'Available';

  const identity = [
    { icon: Mail, label: 'Email', value: user?.email },
    { icon: BadgeCheck, label: 'Employee ID', value: user?.employee_code || '—' },
    { icon: User, label: 'Designation', value: user?.designation || '—' },
    { icon: Building2, label: 'Department', value: user?.department || '—' },
  ];

  const eventKeys = Array.isArray(prefs?.event_keys) ? prefs.event_keys : [];
  const eventPrefs = prefs?.event_preferences || {};

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#37353E]">Settings</h2>
          <p className="text-xs text-[#44444E]">
            Profile, live status, notification preferences and security — available to every role.
          </p>
        </div>
        <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${accessTone(level)}`}>
          <ShieldCheck className="w-3.5 h-3.5" />
          {role} · {level}
        </span>
      </div>

      {prefsError && (
        <p className="text-xs font-semibold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
          {prefsError}
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* ── Profile + profile photo (item 6) ───────────── */}
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Profile</p>
          <div className="flex items-center gap-4">
            <Avatar
              user={user}
              src={avatarUrl}
              size={56}
              className="ring-2 ring-[#D3DAD9]"
              title={user?.full_name}
            />
            <div className="min-w-0">
              <p className="text-base font-bold text-[#37353E] truncate">{user?.full_name}</p>
              <p className="text-xs text-[#44444E] truncate">{user?.designation || 'No designation'}</p>
              <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#715A5A]/15 text-[#715A5A]">
                {role}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-[#715A5A]/40 text-[#715A5A] hover:bg-[#715A5A]/5 cursor-pointer ${
                avatarBusy ? 'opacity-60 pointer-events-none' : ''
              }`}
            >
              {avatarBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
              {avatarUrl ? 'Change photo' : 'Upload photo'}
              <input type="file" accept=".png,.jpg,.jpeg,.gif,.webp,.svg" className="hidden" onChange={uploadAvatar} disabled={avatarBusy} />
            </label>
            {avatarUrl && (
              <button
                type="button"
                onClick={removeAvatar}
                disabled={avatarBusy}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white border border-[#37353E]/15 text-[#44444E] hover:border-rose-300 hover:text-rose-600 disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" /> Remove
              </button>
            )}
            <span className="text-[11px] text-[#44444E]">PNG/JPG/WEBP · max 2 MB</span>
          </div>

          <dl className="divide-y divide-[#D3DAD9]/70">
            {identity.map(({ icon: Icon, label, value }) => (
              <div key={label} className="flex items-center gap-2.5 py-2.5">
                <Icon className="w-3.5 h-3.5 text-[#715A5A] shrink-0" />
                <dt className="text-[11px] font-bold uppercase tracking-wider text-[#44444E] w-28 shrink-0">{label}</dt>
                <dd className="text-xs font-semibold text-[#37353E] truncate">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-[11px] text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-3">
            Profile fields are maintained by your administrator — change your
            employee ID, role or department through Admin → User Access.
          </p>
        </section>

        {/* ── Live status switcher (item 6) ──────────────── */}
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Video className="w-4 h-4 text-[#715A5A]" />
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Live status</p>
            {statusBusy && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" />}
          </div>
          <p className="text-[11px] text-[#44444E]">
            Shown next to your name in Team Details, project cards and comments —
            and used by Auto-DND while you are In Meeting.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {STATUS_OPTIONS.map((opt) => {
              const on = status === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAvailability(opt.id)}
                  disabled={loadingPrefs || statusBusy}
                  title={opt.hint}
                  className={`text-left p-3 rounded-xl border transition-all disabled:opacity-60 ${
                    on
                      ? 'border-[#715A5A] bg-[#715A5A]/8 ring-2 ring-[#715A5A]/25'
                      : 'border-[#37353E]/12 hover:border-[#715A5A]/50 bg-white'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span className={`w-2.5 h-2.5 rounded-full ${opt.dot}`} />
                    <span className="text-xs font-bold text-[#37353E]">{opt.id}</span>
                    {on && <Check className="w-3.5 h-3.5 ml-auto text-[#715A5A]" />}
                  </span>
                  <span className="block text-[10px] text-[#44444E] mt-1 leading-snug">{opt.hint}</span>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-3">
            Current status: <strong className="text-[#37353E]">{loadingPrefs ? '…' : status}</strong>
            {prefs?.dnd_in_meeting && status === 'In Meeting'
              ? ' — Auto-DND is on, so non-critical notifications are held while you are in a meeting.'
              : ''}
          </p>
        </section>

        {/* ── Notification preferences (item 6) ───────────── */}
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4 lg:col-span-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#715A5A]" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Notifications</p>
            </div>
            <button
              type="button"
              onClick={loadPrefs}
              title="Reload saved preferences"
              className="p-1.5 rounded-lg text-[#44444E] hover:bg-[#D3DAD9]/60"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          {loadingPrefs ? (
            <p className="flex items-center gap-2 text-xs text-[#44444E] py-4">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#715A5A]" /> Loading preferences…
            </p>
          ) : !prefs ? (
            <p className="text-xs text-[#44444E] bg-[#D3DAD9]/25 border border-[#37353E]/10 rounded-xl px-3.5 py-4">
              Preferences could not be loaded — use the refresh button to retry.
            </p>
          ) : (
            <>
              {/* Quiet hours */}
              <div className="rounded-xl border border-[#37353E]/12 p-3.5 space-y-2 bg-[#D3DAD9]/15">
                <div className="flex items-center gap-2">
                  <Moon className="w-3.5 h-3.5 text-[#715A5A]" />
                  <p className="text-xs font-bold text-[#37353E]">Quiet Hours</p>
                </div>
                <ToggleRow
                  checked={!!prefs.quiet_hours_enabled}
                  onChange={(v) => patchLocal('quiet_hours_enabled', v)}
                  title="Mute non-critical notifications overnight"
                  hint="System alerts still come through."
                  disabled={savingPrefs}
                />
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <label className="block">
                    <span className="block text-[11px] font-semibold text-[#44444E] mb-1">Start</span>
                    <input
                      type="time" value={prefs.quiet_hours_start || '22:00'}
                      disabled={!prefs.quiet_hours_enabled || savingPrefs}
                      onChange={(e) => patchLocal('quiet_hours_start', e.target.value)}
                      className={`${inputCls} disabled:opacity-60`}
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[11px] font-semibold text-[#44444E] mb-1">End</span>
                    <input
                      type="time" value={prefs.quiet_hours_end || '07:00'}
                      disabled={!prefs.quiet_hours_enabled || savingPrefs}
                      onChange={(e) => patchLocal('quiet_hours_end', e.target.value)}
                      className={`${inputCls} disabled:opacity-60`}
                    />
                  </label>
                </div>
                <p className="text-[10px] text-[#44444E]">
                  The window may wrap midnight (e.g. 22:00 → 07:00).
                </p>
              </div>

              {/* Auto-DND while in a meeting */}
              <div className="rounded-xl border border-[#37353E]/12 p-3.5 bg-[#D3DAD9]/15">
                <div className="flex items-center gap-2 mb-0.5">
                  <Video className="w-3.5 h-3.5 text-[#715A5A]" />
                  <p className="text-xs font-bold text-[#37353E]">Auto-DND while In Meeting</p>
                </div>
                <ToggleRow
                  checked={!!prefs.dnd_in_meeting}
                  onChange={(v) => patchLocal('dnd_in_meeting', v)}
                  title="Hold non-critical notifications while your status is In Meeting"
                  hint="On by default."
                  disabled={savingPrefs}
                />
              </div>

              {/* Role-based event toggles */}
              <div className="rounded-xl border border-[#37353E]/12 p-3.5 space-y-1 bg-[#D3DAD9]/15">
                <p className="text-xs font-bold text-[#37353E]">{role} notification events</p>
                <p className="text-[11px] text-[#44444E]">
                  Only events your role receives — switch off anything you do not want.
                </p>
                <div className="divide-y divide-[#D3DAD9]/70">
                  {eventKeys.length ? (
                    eventKeys.map(([key, label]) => (
                      <ToggleRow
                        key={key}
                        title={label}
                        checked={eventPrefs[key] !== false}
                        disabled={savingPrefs}
                        onChange={(v) => setPrefs((p) => (p
                          ? { ...p, event_preferences: { ...(p.event_preferences || {}), [key]: v } }
                          : p))}
                      />
                    ))
                  ) : (
                    <p className="text-[11px] text-[#44444E] py-2">
                      No event preferences are defined for this role.
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={loadPrefs}
                  disabled={savingPrefs}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-[#37353E]/15 text-[#44444E] hover:bg-slate-50 disabled:opacity-60"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={savePrefs}
                  disabled={savingPrefs}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-60"
                >
                  {savingPrefs ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  {savingPrefs ? 'Saving…' : 'Save notification settings'}
                </button>
              </div>
            </>
          )}
        </section>

        {/* ── Change password ─────────────────────────────── */}
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#715A5A]" />
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Change password</p>
          </div>
          <form onSubmit={submit} className="space-y-3">
            <PasswordField
              label="Current password"
              value={current}
              onChange={setCurrent}
              autoComplete="current-password"
            />
            <PasswordField
              label="New password"
              value={next}
              onChange={setNext}
              autoComplete="new-password"
            />
            <PasswordField
              label="Confirm new password"
              value={confirm}
              onChange={setConfirm}
              autoComplete="new-password"
            />
            <p className="text-[11px] text-[#44444E]">
              Minimum 8 characters, maximum 128, and different from your current
              password. You stay signed in after the change.
            </p>
            {error && (
              <p className="text-[11px] font-semibold text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#37353E] text-white hover:bg-[#2C2A33] disabled:opacity-60"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {busy ? 'Updating…' : 'Update password'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
