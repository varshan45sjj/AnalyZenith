import { useState } from 'react';
import { ShieldUser, LogIn, Loader2, AlertCircle, KeyRound } from 'lucide-react';
import { useApp } from '../ui';

// The 12 reference accounts seeded by backend/scripts/reset_and_seed.py.
// Displayed on the Login page as a credential table with one-click Fill.
export const DEMO_ACCOUNTS = [
  { role: 'Admin', name: 'Rajeshwari Iyer', email: 'rajeshwari.iyer@analyzenith.com', password: 'Admin@1234' },
  { role: 'Manager', name: 'Arjun Mehta', email: 'arjun.mehta@analyzenith.com', password: 'Manager@1234' },
  { role: 'Manager', name: 'Kavya Nair', email: 'kavya.nair@analyzenith.com', password: 'Manager@1234' },
  { role: 'Department Head', name: 'Vikram Subramanian', email: 'vikram.s@analyzenith.com', password: 'DeptHead@1234' },
  { role: 'Department Head', name: 'Meera Deshmukh', email: 'meera.deshmukh@analyzenith.com', password: 'DeptHead@1234' },
  { role: 'Employee', name: 'Karthik Rajan', email: 'karthik.rajan@analyzenith.com', password: 'Emp@1234' },
  { role: 'Employee', name: 'Priya Kapoor', email: 'priya.kapoor@analyzenith.com', password: 'Emp@1234' },
  { role: 'Employee', name: 'Rohan Kulkarni', email: 'rohan.kulkarni@analyzenith.com', password: 'Emp@1234' },
  { role: 'Employee', name: 'Ananya Sharma', email: 'ananya.sharma@analyzenith.com', password: 'Emp@1234' },
  { role: 'Employee', name: 'Siddharth Menon', email: 'siddharth.menon@analyzenith.com', password: 'Emp@1234' },
  { role: 'Client', name: 'David Chen', email: 'david.chen@acmecorp.com', password: 'Client@1234' },
  { role: 'Client', name: 'Sarah Jenkins', email: 'sarah.jenkins@globex.com', password: 'Client@1234' },
];

// AnalyZenith theme badges per RBAC role (#37353E / #44444E / #715A5A / #D3DAD9)
const ROLE_BADGE = {
  Admin: 'bg-[#37353E] text-white',
  Manager: 'bg-[#715A5A] text-white',
  'Department Head': 'bg-[#44444E] text-white',
  Employee: 'bg-[#D3DAD9] text-[#37353E]',
  Client: 'bg-white text-[#44444E] border border-[#37353E]/30',
};

export default function Login() {
  const { login, showToast } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const user = await login(email.trim(), password);
      showToast(`Signed in as ${user.full_name} · ${user.role}`);
    } catch (err) {
      setError(err.message || 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  const fill = (acct) => {
    setEmail(acct.email);
    setPassword(acct.password);
    setError('');
  };

  return (
    <div className="min-h-screen bg-[#D3DAD9] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-5xl bg-white rounded-3xl border border-[#37353E]/15 shadow-xl overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-2">
          {/* Brand panel */}
          <div className="bg-[#37353E] text-white p-8 sm:p-10 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-3">
                <span className="w-11 h-11 rounded-xl bg-[#715A5A] font-bold text-lg flex items-center justify-center">AZ</span>
                <div>
                  <p className="font-bold text-lg leading-tight">AnalyZenith</p>
                  <p className="text-xs text-white/60">ProjectFlow Platform</p>
                </div>
              </div>
              <div className="mt-8 space-y-3">
                <h1 className="text-2xl font-bold leading-snug">
                  Role-based workspace for project delivery
                </h1>
                <p className="text-sm text-white/70 leading-relaxed">
                  Sign in with your role account. Each login sees exactly the modules and
                  actions granted to it — from full system administration down to a
                  client&apos;s project-only view.
                </p>
              </div>
              <div className="mt-6 flex flex-wrap gap-2">
                {['#37353E', '#44444E', '#715A5A', '#5E4A4A', '#D3DAD9'].map((c) => (
                  <span key={c} className="w-7 h-7 rounded-md border border-white/20" style={{ background: c }} title={c} />
                ))}
              </div>
            </div>

            <div className="mt-8 text-[11px] text-white/50">
              Django + DRF · MySQL · React (Vite) — RBAC per AnalyZenith V2 spec
            </div>
          </div>

          {/* Form panel */}
          <div className="p-8 sm:p-10">
            <div className="flex items-center gap-2 text-[#715A5A]">
              <ShieldUser className="w-4 h-4" />
              <span className="text-xs font-bold uppercase tracking-wider">Secure Sign In</span>
            </div>
            <h2 className="mt-2 text-xl font-bold text-[#37353E]">Welcome back</h2>
            <p className="text-xs text-[#44444E] mt-1">
              Enter your credentials, or Fill any of the 12 reference accounts listed below.
            </p>

            <form onSubmit={submit} className="mt-5 space-y-3.5">
              <div>
                <label htmlFor="az-email" className="block text-xs font-semibold text-[#37353E] mb-1.5">
                  Email
                </label>
                <input
                  id="az-email" type="email" required autoComplete="username"
                  value={email} onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@analyzenith.com"
                  className="w-full rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 px-3.5 py-2.5 text-sm text-[#37353E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
                />
              </div>
              <div>
                <label htmlFor="az-password" className="block text-xs font-semibold text-[#37353E] mb-1.5">
                  Password
                </label>
                <input
                  id="az-password" type="password" required autoComplete="current-password"
                  value={password} onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-[#37353E]/15 bg-[#D3DAD9]/20 px-3.5 py-2.5 text-sm text-[#37353E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#715A5A]/30"
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2.5">
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit" disabled={busy}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold bg-[#715A5A] hover:bg-[#5E4A4A] text-white disabled:opacity-60 transition-colors"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
                {busy ? 'Signing in…' : 'Sign In'}
              </button>
            </form>
          </div>
        </div>

        {/* Credential reference — all 12 seeded accounts */}
        <div className="border-t border-[#37353E]/12 bg-[#D3DAD9]/25 p-5 sm:p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#44444E] flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-[#715A5A]" />
              Login credentials — 12 seeded accounts
            </p>
            <p className="text-[10px] text-[#44444E]/80">Click <strong className="text-[#715A5A]">Fill</strong> on a row to populate the form above</p>
          </div>

          <div className="max-h-72 overflow-auto rounded-xl border border-[#37353E]/12 bg-white">
            <table className="w-full min-w-[640px] text-xs border-collapse">
              <thead className="sticky top-0 z-10">
                <tr className="bg-[#37353E] text-white text-left">
                  <th className="px-3 py-2 font-bold text-[10px] uppercase tracking-wider">Role</th>
                  <th className="px-3 py-2 font-bold text-[10px] uppercase tracking-wider">Name</th>
                  <th className="px-3 py-2 font-bold text-[10px] uppercase tracking-wider">Email</th>
                  <th className="px-3 py-2 font-bold text-[10px] uppercase tracking-wider">Password</th>
                  <th className="px-3 py-2 w-16"><span className="sr-only">Fill</span></th>
                </tr>
              </thead>
              <tbody>
                {DEMO_ACCOUNTS.map((a) => {
                  const active = email === a.email;
                  return (
                    <tr
                      key={a.email}
                      className={`border-t border-[#37353E]/8 transition-colors ${
                        active ? 'bg-[#715A5A]/10' : 'hover:bg-[#D3DAD9]/40'
                      }`}
                    >
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${ROLE_BADGE[a.role]}`}>
                          {a.role}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-semibold text-[#37353E] whitespace-nowrap">{a.name}</td>
                      <td className="px-3 py-2 font-mono text-[10px] text-[#44444E] whitespace-nowrap">{a.email}</td>
                      <td className="px-3 py-2 font-mono text-[10px] text-[#44444E] whitespace-nowrap">{a.password}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button" onClick={() => fill(a)}
                          className={`px-3 py-1 rounded-lg text-[10px] font-bold transition-colors ${
                            active
                              ? 'bg-[#37353E] text-white'
                              : 'bg-[#715A5A] hover:bg-[#5E4A4A] text-white'
                          }`}
                        >
                          Fill
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="text-[10px] text-[#44444E]/80">
            Accounts are seeded into MySQL by <span className="font-mono">backend/scripts/reset_and_seed.py</span> —
            passwords are stored as Django hashes, never in plain text in the database.
          </p>
        </div>
      </div>
    </div>
  );
}
