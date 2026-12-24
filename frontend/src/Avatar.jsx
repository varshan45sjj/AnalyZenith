// =========================================================
// Shared avatar (item 6): profile photo with an initials
// fallback. Used in the top bar, sidebar, Team Details cards,
// employee profile and comments — one source of truth so a
// Settings upload reflects everywhere immediately.
// =========================================================
import { useState } from 'react';
import { mediaUrl } from './api';

export const initialsOf = (name = '') =>
  String(name).split(/\s+/).filter(Boolean).slice(0, 2)
    .map((w) => w[0].toUpperCase()).join('') || '?';

export default function Avatar({ user, name, src, size = 40, className = '', title, bg = '#37353E' }) {
  const [broken, setBroken] = useState(false);
  const label = name || user?.full_name || '';
  const url = broken ? null : src || user?.avatar_url || null;

  const base = `rounded-full shrink-0 flex items-center justify-center font-bold text-white ${className}`;
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) };
  const accessibleTitle = title || label;

  if (url) {
    return (
      <img
        src={mediaUrl(url)}
        alt={label || 'avatar'}
        title={accessibleTitle}
        className={`${base} object-cover bg-[#D3DAD9]`}
        style={style}
        onError={() => setBroken(true)} // deleted file → initials fallback
      />
    );
  }
  return (
    <span
      title={accessibleTitle}
      className={base}
      style={{ ...style, background: bg }}
      aria-label={label || 'avatar'}
    >
      {initialsOf(label)}
    </span>
  );
}
