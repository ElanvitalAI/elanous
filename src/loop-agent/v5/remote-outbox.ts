import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ElanSignal } from './signals.js';

export interface RemoteMemoryAddress {
  readonly template: string;
  readonly area: string;
  readonly instance: string;
}

export type ElanRemoteMutation =
  | { kind: 'signal'; signal: ElanSignal }
  | { kind: 'remember'; address: RemoteMemoryAddress; key: string; text: string; forgetAfterD: number }
  | { kind: 'promote'; address: RemoteMemoryAddress; keys: readonly string[]; approvedBy: string };

export interface ElanRemoteEnvelope {
  readonly id: string;
  readonly mutation: ElanRemoteMutation;
}

export interface ElanRemoteOutbox {
  readonly source: string;
  enqueue(mutation: ElanRemoteMutation): void;
  flush(): Promise<void>;
  status(): { readonly pending: number; readonly display: string | null };
}

export interface ElanRemoteOutboxOptions {
  readonly directory: string;
  /** Resolve only after Nexus durably accepts this id, including replays of the same id. */
  readonly send: (envelope: ElanRemoteEnvelope) => Promise<void>;
}

export function createElanRemoteOutbox(options: ElanRemoteOutboxOptions): ElanRemoteOutbox {
  mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  function useDb<T>(operation: (db: Database) => T): T {
    const db = new Database(join(options.directory, 'outbox.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec('CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, payload TEXT NOT NULL)');
      return operation(db);
    } finally {
      db.close();
    }
  }

  async function replay(): Promise<void> {
    for (;;) {
      const row = useDb(db => db.query<{ id: string; payload: string }, []>(
        'SELECT id, payload FROM outbox ORDER BY seq LIMIT 1',
      ).get());
      if (!row) return;
      await options.send({ id: row.id, mutation: JSON.parse(row.payload) as ElanRemoteMutation });
      useDb(db => db.run('DELETE FROM outbox WHERE id = ?', [row.id]));
    }
  }

  const source = useDb(db => {
    db.exec('CREATE TABLE IF NOT EXISTS identity (slot INTEGER PRIMARY KEY, source TEXT NOT NULL)');
    db.run('INSERT OR IGNORE INTO identity VALUES (1, ?)', [randomUUID()]);
    return db.query<{ source: string }, []>('SELECT source FROM identity WHERE slot = 1').get()!.source;
  });
  let active: Promise<void> | undefined;
  return {
    source,
    enqueue(mutation) {
      useDb(db => db.run('INSERT INTO outbox (id, payload) VALUES (?, ?)', [randomUUID(), JSON.stringify(mutation)]));
    },
    flush() {
      return active ??= replay().finally(() => { active = undefined; });
    },
    status() {
      const pending = useDb(db => db.query<{ count: number }, []>('SELECT COUNT(*) AS count FROM outbox').get()!.count);
      return { pending, display: pending ? `Nexus delivery pending (${pending})` : null };
    },
  };
}
