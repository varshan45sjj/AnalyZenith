// =========================================================
// Real-time live sync (item 7) — Django Channels WebSocket
// `/ws/live-updates/?token=<DRF token>` with graceful fallback:
//
//   • exponential-backoff reconnect (1s → 2s → … → 30s)
//   • while the socket is not live, a silent polling tick every 25s
//     drives the same refetch handlers (no page reload, no focus loss)
//   • a catch-up tick fires whenever the tab becomes visible again
//
// Pages subscribe with `useLiveSync(keys, handler)`; `keys` matches the
// event's `type` or `entity` (e.g. 'task_updated' | 'task' | 'budget').
// Handlers must refetch silently (setState only — never remount forms).
// =========================================================
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getToken, liveUpdatesUrl } from './api';
import { useApp } from './ui';

const LiveSyncCtx = createContext(null);

/** 'connecting' | 'live' | 'polling' | 'offline' */
export const useLiveSyncStatus = () => useContext(LiveSyncCtx)?.status || 'offline';

const POLL_MS = 25000;
const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const HANDSHAKE_TIMEOUT_MS = 5000;

export function RealtimeSyncProvider({ children }) {
  const { user } = useApp();
  const [status, setStatus] = useState('offline');
  const subsRef = useRef(new Set());

  const dispatch = useCallback((event) => {
    subsRef.current.forEach((sub) => {
      const match =
        event.type === '__poll__' ||
        sub.keys.length === 0 ||
        sub.keys.includes(event.type) ||
        sub.keys.includes(event.entity);
      if (match) {
        try {
          sub.fn(event);
        } catch {
          /* one bad handler must not break the fan-out */
        }
      }
    });
  }, []);

  const subscribe = useCallback((keys, fn) => {
    const sub = { keys: Array.isArray(keys) ? keys : [keys], fn };
    subsRef.current.add(sub);
    return () => subsRef.current.delete(sub);
  }, []);

  // ---- WebSocket lifecycle --------------------------------------------
  useEffect(() => {
    if (!user) {
      setStatus('offline');
      return undefined;
    }
    const token = getToken();
    if (!token) {
      setStatus('offline');
      return undefined;
    }

    let ws = null;
    let disposed = false;
    let attempt = 0;
    let reconnectTimer = null;
    let handshakeTimer = null;
    let pollTimer = null;

    const startPolling = () => {
      if (pollTimer || disposed) return;
      pollTimer = setInterval(() => {
        if (!document.hidden) dispatch({ type: '__poll__' });
      }, POLL_MS);
    };
    const stopPolling = () => {
      clearInterval(pollTimer);
      pollTimer = null;
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      attempt += 1;
      reconnectTimer = setTimeout(connect, delay);
    };

    const connect = () => {
      if (disposed) return;
      setStatus((s) => (s === 'live' ? s : 'connecting'));
      try {
        ws = new WebSocket(liveUpdatesUrl(token));
      } catch {
        startPolling();
        scheduleReconnect();
        return;
      }
      // If the handshake never completes, fall back to polling + retry.
      handshakeTimer = setTimeout(() => {
        if (ws && ws.readyState !== WebSocket.OPEN) {
          try {
            ws.close();
          } catch { /* already closed */ }
        }
      }, HANDSHAKE_TIMEOUT_MS);

      ws.onopen = () => {
        clearTimeout(handshakeTimer);
        attempt = 0;
        setStatus('live');
        stopPolling();
      };
      ws.onmessage = (e) => {
        let ev;
        try {
          ev = JSON.parse(e.data);
        } catch {
          return;
        }
        if (!ev || typeof ev.type !== 'string' || ev.type === 'connected') return;
        dispatch(ev);
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch { /* already closed */ }
      };
      ws.onclose = () => {
        clearTimeout(handshakeTimer);
        if (disposed) return;
        setStatus('polling');
        startPolling(); // graceful fallback until the socket returns
        scheduleReconnect();
      };
    };

    connect();

    // Tab visible again → one catch-up refetch (covers missed events).
    const onVis = () => {
      if (!document.hidden && status !== 'connecting') dispatch({ type: '__poll__' });
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      disposed = true;
      clearTimeout(handshakeTimer);
      clearTimeout(reconnectTimer);
      stopPolling();
      document.removeEventListener('visibilitychange', onVis);
      try {
        ws && ws.close();
      } catch { /* noop */ }
      setStatus('offline');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, dispatch]);

  const value = { status, subscribe, dispatch };
  return <LiveSyncCtx.Provider value={value}>{children}</LiveSyncCtx.Provider>;
}

/**
 * Subscribe a silent refetch handler to live events.
 *
 *   const load = useCallback(() => getRequest('/budget/…').then(setData), []);
 *   useLiveSync(['budget', 'expense', 'project'], load);
 *
 * `keys` match `event.type` or `event.entity`; the handler is also invoked
 * on polling ticks (`__poll__`) while the WebSocket is down.
 */
export function useLiveSync(keys, handler) {
  const ctx = useContext(LiveSyncCtx);
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const key = Array.isArray(keys) ? keys.join('|') : String(keys);

  useEffect(() => {
    if (!ctx) return undefined;
    const list = key ? key.split('|') : [];
    return ctx.subscribe(list, (ev) => handlerRef.current && handlerRef.current(ev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, key]);
}
