import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { IS_ANDROID } from '../types';
import { Track } from '../types';
import { advanceQueue, createQueue, discardMissingTrack, emptyQueue, insertQueue, MobileQueue, moveQueueEntry, moveQueueTo, parseQueue, previousQueue, queueCurrent, removeQueueEntry, shuffleQueue } from './queue';

export interface MobileLoadOptions { autoplay?: boolean; position?: number; native?: boolean }
const KEY = 'dmex_mobile_queue_v1';
export function useMobilePlayback(enabled: boolean, ready: boolean, library: Track[], load: (track: Track, options?: MobileLoadOptions) => Promise<void>, stats: (path: string, seconds: number, counted: boolean) => void, onMissing?: (path: string) => void) {
  const [queue, setQueue] = useState<MobileQueue>(() => enabled ? parseQueue(localStorage.getItem(KEY)) : emptyQueue());
  const ref = useRef(queue), libraryRef = useRef(library), loader = useRef(load), statsRef = useRef(stats);
  ref.current = queue; libraryRef.current = library; loader.current = load; statsRef.current = stats;
  const missingCallback = useRef(onMissing); missingCallback.current = onMissing;
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [hydrated, setHydrated] = useState(!enabled);
  const [recent, setRecent] = useState<Record<string, number>>(() => { try { return JSON.parse(localStorage.getItem('dmex_mobile_recent_v1') || '{}'); } catch { return {}; } });
  const nextBlock = useRef<string | undefined>(undefined), intent = useRef(0), restored = useRef(false);
  const fallback = useRef<Track | null>(null);
  const telemetry = useRef({ path: '', time: 0, listened: 0, pending: 0, counted: false });
  const nativeRevision = useRef(0);
  const pendingSync = useRef(Promise.resolve());
  const adopt = useRef<(snapshot: {queue: MobileQueue; revision: number; playing: boolean}) => void>(() => {});
  const commit = useCallback((value: MobileQueue, force = false) => {
    const expected = ref.current.currentId;
    ref.current = value; setQueue(value);
    if (enabled && IS_ANDROID) pendingSync.current = pendingSync.current.then(async () => {
      const snapshot = await invoke<{queue: MobileQueue; revision: number; playing: boolean}>('mobile_queue_sync', { queue: value, expected, force });
      if (snapshot.queue.currentId !== value.currentId) adopt.current(snapshot);
      else nativeRevision.current = Math.max(nativeRevision.current, snapshot.revision);
    }).catch(() => setError('Background queue could not be synchronized.'));
  }, [enabled]);
  adopt.current = snapshot => {
    if (!snapshot.queue?.entries || snapshot.revision <= nativeRevision.current) return;
    nativeRevision.current = snapshot.revision;
    const changed = snapshot.queue.currentId !== ref.current.currentId;
    ref.current = snapshot.queue; setQueue(snapshot.queue);
    if (changed) {
      const entry = queueCurrent(snapshot.queue);
      if (entry) { flush(); telemetry.current = { path: entry.track.path, time: snapshot.queue.position || 0, listened: 0, pending: 0, counted: false }; void loader.current(entry.track, { native: true, autoplay: snapshot.playing }).catch(() => setError('Player display could not be updated.')); }
    }
  };
  useEffect(() => {
    if (!enabled || !IS_ANDROID) return;
    let disposed = false;
    const subscription = listen<{queue: MobileQueue; revision: number; playing: boolean}>('mobile-queue-changed', event => adopt.current(event.payload));
    const errors = listen<string>('mobile-queue-error', event => setError(event.payload));
    const refresh = () => { if (!document.hidden) void invoke<{queue: MobileQueue; revision: number; playing: boolean} | null>('mobile_queue_snapshot', { after: nativeRevision.current }).then(value => { if (!disposed && value) adopt.current(value); }).catch(() => {}); };
    document.addEventListener('visibilitychange', refresh);
    const timer = setInterval(refresh, 1000);
    return () => { disposed = true; clearInterval(timer); document.removeEventListener('visibilitychange', refresh); void subscription.then(stop => stop()); void errors.then(stop => stop()); };
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    Promise.all([
      invoke<string | null>('get_setting', { key: KEY }),
      invoke<string | null>('get_setting', { key: 'dmex_mobile_position_v1' }),
    ]).then(([raw, position]) => {
      if (!active) return;
      const restored = raw ? parseQueue(raw) : ref.current;
      if (position) { try { const saved = JSON.parse(position); if (saved.currentId === restored.currentId && Number.isFinite(saved.position)) restored.position = Math.max(0, saved.position); } catch {} }
      // The database is authoritative; browser storage is a fallback for migration.
      ref.current = restored; setQueue(restored);
    }).catch(() => setError('Saved queue could not be read. Using the available local copy.')).finally(() => { if (active) setHydrated(true); });
    return () => { active = false; };
  }, [enabled, commit]);
  useEffect(() => {
    if (!enabled || !hydrated) return;
    const timer = setTimeout(() => {
      const raw = JSON.stringify(ref.current);
      try { localStorage.setItem(KEY, raw); } catch { setError('Queue could not be saved on this device.'); }
      if (!IS_ANDROID) invoke('set_setting', { key: KEY, value: raw }).catch(() => setError('Queue backup could not be saved. Your current session is still available.'));
    }, 350);
    return () => clearTimeout(timer);
  }, [queue, enabled, hydrated]);
  const flush = useCallback(() => {
    const t = telemetry.current, seconds = Math.floor(t.pending);
    if (seconds > 0 && t.path) { t.pending -= seconds; void invoke('update_play_stats', { path: t.path, seconds }).then(() => statsRef.current(t.path, seconds, false)).catch(() => setError('Listening history could not be saved.')); }
  }, []);
  const run = useCallback(async (value: MobileQueue, options: MobileLoadOptions = {}) => {
    if (!queueCurrent(value)) return;
    const id = ++intent.current;
    flush(); nextBlock.current = undefined;
    setError(''); setBusy(true);
    const attempted = new Set<string>();
    try {
      while (id === intent.current && attempted.size < 64) {
        const entry = queueCurrent(value); if (!entry) break;
        attempted.add(entry.track.path);
        telemetry.current = { path: entry.track.path, time: options.position || 0, listened: 0, pending: 0, counted: false };
        commit(value, true);
        await pendingSync.current;
        try { await loader.current(libraryRef.current.find(t => t.path === entry.track.path) || entry.track, options); return; }
        catch {
          if (id !== intent.current) return;
          const result = entry.track.source === 'cloud' ? null : await invoke<{removed: boolean; status: string}>('remove_missing_track', { path: entry.track.path }).catch(() => null);
          if (!result?.removed) { if (id === intent.current) setError(`Could not open ${entry.track.name}. ${result?.status === 'permission' ? 'Restore music access, then retry.' : 'Retry or skip this track.'}`); return; }
          libraryRef.current = libraryRef.current.filter(track => track.path !== entry.track.path);
          missingCallback.current?.(entry.track.path);
          setRecent(previous => { const next = { ...previous }; delete next[entry.track.path]; localStorage.setItem('dmex_mobile_recent_v1', JSON.stringify(next)); return next; });
          if (id !== intent.current) { commit(discardMissingTrack(ref.current, entry.track.path)); return; }
          value = discardMissingTrack(value, entry.track.path);
          if (!queueCurrent(value)) {
            const candidates = libraryRef.current.filter(track => !attempted.has(track.path));
            const selected = candidates[Math.floor(Math.random() * candidates.length)];
            value = selected ? createQueue([selected, ...candidates.filter(track => track.path !== selected.path)], selected, 'Tracks', true) : emptyQueue();
          }
          commit(value); options = { autoplay: options.autoplay, position: 0 };
        }
      }
      if (id === intent.current) setError(attempted.size >= 64 ? 'Too many unavailable tracks. Add your music source again or choose another track.' : 'No playable tracks remain in this queue or library.');
    }
    finally { if (id === intent.current) setBusy(false); }
  }, [commit, flush]);
  useEffect(() => {
    if (!enabled || !ready || !hydrated || restored.current) return;
    restored.current = true;
    if (queueCurrent(ref.current)) void run(ref.current, { autoplay: false, position: ref.current.position });
    else if (fallback.current) void run(createQueue([fallback.current], fallback.current, 'Restored track'), { autoplay: false });
  }, [enabled, ready, hydrated, run]);
  useEffect(() => {
    if (!enabled) return;
    const save = () => {
      flush();
      try { localStorage.setItem(KEY, JSON.stringify(ref.current)); } catch {}
      if (!IS_ANDROID) void invoke('set_setting', { key: KEY, value: JSON.stringify(ref.current) }).catch(() => setError('Queue position could not be saved.'));
    };
    const timer = setInterval(save, 10000);
    window.addEventListener('pagehide', save); document.addEventListener('visibilitychange', save);
    return () => { clearInterval(timer); save(); window.removeEventListener('pagehide', save); document.removeEventListener('visibilitychange', save); };
  }, [enabled, flush]);
  const progress = useCallback((time: number, playing: boolean) => {
    if (!enabled) return;
    const t = telemetry.current, delta = time - t.time; t.time = time;
    ref.current.position = time;
    if (!playing) { flush(); return; }
    if (delta > 0 && delta < 2) { t.listened += delta; t.pending += delta; }
    if (t.pending >= 15) flush();
    const entry = queueCurrent(ref.current), threshold = Math.min(30, (entry?.track.duration || 60) / 2);
    if (entry && t.listened >= threshold && !t.counted) {
      t.counted = true;
      const now = Date.now();
      setRecent(prev => { const next = { ...prev, [entry.track.path]: now }; localStorage.setItem('dmex_mobile_recent_v1', JSON.stringify(next)); return next; });
      void invoke('record_play', { path: entry.track.path }).then(() => statsRef.current(entry.track.path, 0, true)).catch(() => setError('Play count could not be saved.'));
    }
  }, [enabled, flush]);
  return { queue, recent, error, busy, progress, dismissError: () => setError(''),
    start: (tracks: Track[], track: Track, origin: string, shuffled = false) => run(createQueue(tracks, track, origin, shuffled)),
    restoreFallback: (track: Track) => { fallback.current = track; if (enabled && ready && hydrated && !ref.current.entries.length) void run(createQueue([track], track, 'Restored track'), { autoplay: false }); },
    next: (automatic = false) => { const next = advanceQueue(ref.current, automatic); if (next) void run(next); return !!next; },
    previous: () => { const previous = previousQueue(ref.current); if (previous) void run(previous); },
    jump: (id: string) => { if (ref.current.entries.some(e => e.id === id)) void run({ ...ref.current, currentId: id, history: ref.current.currentId ? [...ref.current.history, ref.current.currentId] : [], position: 0 }); },
    retry: () => run(ref.current, { position: ref.current.position }),
    add: (tracks: Track[], next: boolean) => { const value = insertQueue(ref.current, tracks, next, nextBlock.current); if (next) nextBlock.current = value.entries.filter(e => !ref.current.entries.some(old => old.id === e.id)).slice(-1)[0]?.id; commit(value); },
    remove: (id: string) => commit(removeQueueEntry(ref.current, id)),
    move: (id: string, direction: -1 | 1) => commit(moveQueueEntry(ref.current, id, direction)),
    moveTo: (id: string, target: number) => commit(moveQueueTo(ref.current, id, target)),
    clear: () => { const q = ref.current, index = q.entries.findIndex(e => e.id === q.currentId); commit({ ...q, entries: index >= 0 ? q.entries.slice(0, index + 1) : [] }); },
    replace: (snapshot: MobileQueue) => { if (snapshot.currentId === ref.current.currentId) commit({ ...snapshot, position: ref.current.position }); else setError('The current track changed. Your active queue was kept.'); },
    toggleShuffle: () => commit(shuffleQueue(ref.current, !ref.current.shuffle)),
    toggleRepeat: () => { const q = ref.current; commit({ ...q, repeat: q.repeat === 'OFF' ? 'ALL' : q.repeat === 'ALL' ? 'ONE' : 'OFF' }); },
  };
}
export type MobilePlayback = ReturnType<typeof useMobilePlayback>;
