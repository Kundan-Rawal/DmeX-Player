export interface LegacyVault {
  get<T>(key: string): Promise<T | undefined | null>;
  set(key: string, value: unknown): Promise<unknown>;
  save(): Promise<unknown>;
}
export function createDurableVault(backend: {
  loadLegacy: () => Promise<LegacyVault>;
  read: (key: string) => Promise<string | null>;
  write: (key: string, value: string) => Promise<unknown>;
  mirrorError?: (error: unknown) => void;
}) {
  let legacy: Promise<LegacyVault> | undefined;
  let pending: Promise<unknown> = Promise.resolve();
  const initialize = () => legacy ??= backend.loadLegacy().catch(error => { legacy = undefined; throw error; });
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  };
  return {
    initialize,
    get: <T>(key: string): Promise<T | null> => serialize(async () => {
      const raw = await backend.read(key);
      if (raw !== null) return JSON.parse(raw) as T;
      const value = await (await initialize()).get<T>(key) ?? null;
      if (value !== null) await backend.write(key, JSON.stringify(value));
      return value;
    }),
    set: (key: string, value: unknown): Promise<void> => serialize(async () => {
      const raw = JSON.stringify(value);
      if (raw === undefined) throw new Error('Cannot save undefined state');
      // SQLite commit is authoritative. A failed save must reach the caller.
      await backend.write(key, raw);
      try { const store = await initialize(); await store.set(key, value); await store.save(); }
      catch (error) { backend.mirrorError?.(error); }
    }),
  };
}
