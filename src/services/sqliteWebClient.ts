import type { SqliteDiagnostics, SqliteDriverAdapter, SqliteTransactionStep } from './sqliteDriver';

type WorkerReply = { id: number; ok: boolean; result?: any; error?: string };

class BrowserSqliteWorkerClient implements SqliteDriverAdapter {
  readonly engineName = 'web:sqlite-opfs-sahpool' as const;
  private worker: Worker;
  private sequence = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private ready: Promise<void>;
  private closed = false;

  constructor() {
    this.worker = new Worker(new URL('./sqliteWebWorker.ts', import.meta.url), { type: 'module', name: 'tejarty-sqlite-opfs' });
    this.worker.addEventListener('message', (event: MessageEvent<WorkerReply>) => {
      const message = event.data;
      if (!message || typeof message.id !== 'number') return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.ok) pending.resolve(message.result);
      else pending.reject(new Error(message.error || 'Browser SQLite worker request failed'));
    });
    const rejectAll = (error: Error) => {
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    };
    this.worker.addEventListener('error', (event) => {
      rejectAll(new Error(event.message || 'Browser SQLite worker crashed'));
    });
    this.worker.addEventListener('messageerror', () => {
      rejectAll(new Error('Browser SQLite worker returned a message that could not be deserialized.'));
    });
    this.ready = this.request('__init').then(() => undefined).catch((error) => {
      // A failed initialization must not poison the tab-wide singleton. The
      // worker releases its OPFS lock on init failure; discard it so a later
      // operation can create a fresh worker and retry SQLite initialization.
      this.closed = true;
      this.worker.terminate();
      if (instance === this) instance = null;
      throw error;
    });
  }

  private request(method: string, args: any[] = []): Promise<any> {
    if (this.closed) return Promise.reject(new Error('Browser SQLite worker is closed.'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, method, args });
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private async call(method: string, args: any[] = []): Promise<any> {
    await this.ready;
    return this.request(method, args);
  }

  async query(sql: string, params: any[] = []): Promise<any[]> {
    const rows = await this.call('query', [sql, params]);
    if (!Array.isArray(rows)) throw new Error('Browser SQLite query returned an invalid result.');
    return rows;
  }

  async queryOne(sql: string, params: any[] = []): Promise<any | null> {
    return this.call('queryOne', [sql, params]);
  }

  async execute(sql: string, params: any[] = []): Promise<{ changes: number }> {
    const result = await this.call('execute', [sql, params]);
    const changes = Number(result?.changes);
    if (!Number.isFinite(changes) || changes < 0) throw new Error('Browser SQLite execute returned an invalid result.');
    return { changes };
  }

  async runTransaction(steps: SqliteTransactionStep[]): Promise<any[]> {
    const result = await this.call('runTransaction', [steps]);
    if (!Array.isArray(result)) throw new Error('Browser SQLite transaction returned an invalid result.');
    return result;
  }

  async kvGet<T = any>(namespace: string, key: string): Promise<T | null> {
    return this.call('kvGet', [namespace, key]) as Promise<T | null>;
  }

  async kvSet<T = any>(namespace: string, key: string, value: T): Promise<void> {
    await this.call('kvSet', [namespace, key, value]);
  }

  async kvRemove(namespace: string, key: string): Promise<void> {
    await this.call('kvRemove', [namespace, key]);
  }

  async writeMedia(mediaKey: string, dataUrl: string): Promise<void> {
    await this.call('writeMedia', [mediaKey, dataUrl]);
  }

  async readMedia(mediaKey: string): Promise<string | null> {
    return this.call('readMedia', [mediaKey]) as Promise<string | null>;
  }

  async getDiagnostics(): Promise<SqliteDiagnostics> {
    return this.call('diagnostics');
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try { await this.call('shutdown'); } finally {
      this.closed = true;
      this.worker.terminate();
      if (instance === this) instance = null;
      const error = new Error('Browser SQLite worker was closed.');
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    }
  }
}

let instance: BrowserSqliteWorkerClient | null = null;

/** Returns a single worker-backed persistent SQLite connection for this tab. */
export function getBrowserSqliteDriver(): SqliteDriverAdapter {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    throw new Error('Browser SQLite is only available in a browser worker environment.');
  }
  if (!instance) instance = new BrowserSqliteWorkerClient();
  return instance;
}
