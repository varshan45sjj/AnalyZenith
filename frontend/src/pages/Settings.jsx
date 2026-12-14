import { useState } from 'react';
import { KeyRound, Eye, EyeOff, Mail, BadgeCheck, Building2, ShieldCheck, User, Save, Loader2 } from 'lucide-react';
import { useApp } from '../ui';
import { accessTone, accessLevel } from '../access';
import { patchRequest, ApiError } from '../api';

// =========================================================
// Settings — available to EVERY role (ACCESS_MATRIX.settings
// = 'Own Account' for all). Two cards:
//   1. Profile   — identity restored from GET /api/auth/me/
//   2. Security  — self-service password change via
//                  PATCH /api/accounts/me/password/
// =========================================================

const inputCls =
  'w-full rounded-lg border border-[#37353E]/15 px-3 py-2 text-xs text-[#37353E] bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30';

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

export default function Settings() {
  const { user, role, showToast } = useApp();
  const level = accessLevel('settings', role);

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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

  const initials = (user?.full_name || '?')
    .split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  const identity = [
    { icon: Mail, label: 'Email', value: user?.email },
    { icon: BadgeCheck, label: 'Employee ID', value: user?.employee_code || '—' },
    { icon: User, label: 'Designation', value: user?.designation || '—' },
    { icon: Building2, label: 'Department', value: user?.department || '—' },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#37353E]">Settings</h2>
          <p className="text-xs text-[#44444E]">
            Your account profile and security — available to every role.
          </p>
        </div>
        <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${accessTone(level)}`}>
          <ShieldCheck className="w-3.5 h-3.5" />
          {role} · {level}
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* ── Profile ─────────────────────────────────────── */}
        <section className="bg-white rounded-2xl border border-[#37353E]/15 shadow-sm p-5 space-y-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E]">Profile</p>
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-full bg-[#37353E] text-white text-base font-bold flex items-center justify-center shrink-0">
              {initials}
            </div>
            <div className="min-w-0">
              <p className="text-base font-bold text-[#37353E] truncate">{user?.full_name}</p>
              <p className="text-xs text-[#44444E] truncate">{user?.designation || 'No designation'}</p>
              <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#715A5A]/15 text-[#715A5A]">
                {role}
              </span>
            </div>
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
