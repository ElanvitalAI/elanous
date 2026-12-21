import { Database } from 'bun:sqlite';
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createSqliteGraphMemoryPort } from '../../graph-runner/memory-scopes.js';
import { createElanMemory } from '../../loop-agent/v5/elan-memory.js';
import { readElanRemoteToken } from '../../loop-agent/v5/remote-client.js';
import { ELAN_SIGNAL_KINDS } from '../../loop-agent/v5/task-spec.js';
import type { RemoteMemoryAddress } from '../../loop-agent/v5/remote-outbox.js';

const matches = (a: string, b: string): boolean => {
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function memoryAddress(raw: unknown): RemoteMemoryAddress | null {
  const { template, area, instance } = object(raw);
  return identifier(template) && identifier(area) && identifier(instance) ? { template, area, instance } : null;
}

function signalIsValid(signal: Record<string, unknown>): boolean {
  return (ELAN_SIGNAL_KINDS as readonly unknown[]).includes(signal.kind)
    && identifier(signal.source) && count(signal.seq) && identifier(signal.elan) && identifier(signal.template)
    && typeof signal.at === 'string' && Number.isFinite(Date.parse(signal.at))
    && typeof signal.body === 'string' && (signal.owner === null || typeof signal.owner === 'string')
    && Array.isArray(signal.subscribers) && signal.subscribers.every(s => typeof s === 'string')
    && typeof signal.held === 'boolean' && signal.to === 'nexus';
}

/** One authenticated world namespace. Signals share one cursor; recall keeps the existing Elan area/run rules. */
export async function handleElanRemote(req: Request, options: { stateRoot: string; token: string; universe: 'prod' | 'test'; rememberOnly?: boolean }) {
  const bad = () => Response.json({ error: 'Invalid Elan request' }, { status: 400 });
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
  if (!options.token || !matches(req.headers.get('authorization') ?? '', `Bearer ${options.token}`))
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  let body: Record<string, unknown>;
  try { body = object(await req.json()); } catch { return bad(); }

  const root = join(options.stateRoot, 'elans');
  const tenant = 'local'; // same central memory namespace as a single-machine Elan
  function memory(address: RemoteMemoryAddress, forgetAfterD: number) {
    const port = createSqliteGraphMemoryPort({ root: join(root, 'memory'),
      identity: { memberId: tenant, universe: options.universe, provenance: options.universe === 'prod' ? 'real' : 'sim' } });
    return createElanMemory({ ...address, forgetAfterD, tenant, port, strictRecall: true });
  }

  const envelope = object(body.envelope);
  const mutation = object(envelope.mutation);
  if (options.rememberOnly && (body.action !== 'deliver' || mutation.kind !== 'remember'))
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  if (body.action === 'signals' || (body.action === 'deliver' && mutation.kind === 'signal')) {
    const signal = object(mutation.signal);
    if (body.action === 'signals' ? !count(body.after) : !identifier(envelope.id) || !signalIsValid(signal)) return bad();
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const db = new Database(join(root, 'signals.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec('CREATE TABLE IF NOT EXISTS signals (cursor INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, payload TEXT NOT NULL)');
      if (body.action === 'signals') {
        const rows = db.query<{ cursor: number; payload: string }, [number]>(
          'SELECT cursor, payload FROM signals WHERE cursor > ? ORDER BY cursor LIMIT 100',
        ).all(body.after as number);
        return Response.json(rows.map(row => ({ cursor: row.cursor, signal: JSON.parse(row.payload) })));
      }
      db.run('INSERT INTO signals (id, payload) VALUES (?, ?) ON CONFLICT(id) DO NOTHING',
        [envelope.id as string, JSON.stringify(signal)]);
      return Response.json({ accepted: true });
    } finally { db.close(); }
  }
  if (body.action === 'recall') {
    const address = memoryAddress(body.address);
    if (!address || typeof body.goal !== 'string' || !count(body.topK) || !count(body.maxLessons)) return bad();
    return Response.json(await memory(address, 1).recall(body.goal, body.topK, body.maxLessons));
  }
  const address = memoryAddress(mutation.address);
  if (body.action !== 'deliver' || !identifier(envelope.id) || !address) return bad();
  if (mutation.kind === 'remember' && identifier(mutation.key) && typeof mutation.text === 'string'
    && typeof mutation.forgetAfterD === 'number' && Number.isFinite(mutation.forgetAfterD) && mutation.forgetAfterD > 0) {
    await memory(address, mutation.forgetAfterD).record(mutation.key, mutation.text);
  } else if (mutation.kind === 'promote' && Array.isArray(mutation.keys) && mutation.keys.every(identifier)
    && identifier(mutation.approvedBy)) {
    await memory(address, 1).promote(mutation.keys, mutation.approvedBy);
  } else return bad();
  return Response.json({ accepted: true });
}

export async function liveElanRemote(req: Request, stateRoot: string, universe: 'prod' | 'test', rememberOnly = false) {
  let token: string;
  try { token = readElanRemoteToken(process.env.ELANOUS_ELAN_REMOTE_TOKEN_FILE ?? ''); }
  catch { return Response.json({ error: 'Elan remote is disabled' }, { status: 503 }); }
  return handleElanRemote(req, { stateRoot, token, universe, rememberOnly });
}
