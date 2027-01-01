// The owner ledger and tick log show observations. Policy controls eligibility.
// A failed probe yields a handoff. A pending card survives a failed decision write or worker restart.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { debug } from '../../debug/log.js';
import { DecisionLedger, type RaiseInput } from '../../decisions/decision-ledger.js';
import { acquireLockAsync, withFileLockSync } from '../../storage/file-lock.js';
import { hitlPolicy, tierRef } from '../../work-canvas/hitl.js';
import { watchPromisePolicy } from './policy.js';
import { appendMessage, loadSession, sessionRoot } from '../../session/index.js';

type Target = { url: string } | { command: [string, ...string[]] };
type Condition = { kind: 'changed' } | { kind: 'contains' | 'not-contains'; text: string };
type Outcome = 'changed' | 'handoff';
export type WatchProbe = (target: Target) => Promise<string> | string;

// every is in minutes. until is an absolute instant.
interface WatchInput {
  owner: string;
  sessionId?: string;
  target: Target;
  condition: Condition;
  every: number;
  until: Date;
}

export interface Observation {
  type: 'observation';
  id: string;
  at: number;
  matched: boolean;
  digest: string;
}

interface WatchRow extends Omit<WatchInput, 'until'> {
  id: string;
  until: number;
  nextAt: number;
  status: 'active' | 'fired' | 'handoff' | 'expired' | 'stopped';
  previous?: string;
  observations?: Observation[];
  pending?: { outcome: Outcome; at: number };
  decisionId?: string;
}

const minute = 60_000;

function readRows(path: string): WatchRow[] {
  try {
    return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as WatchRow | Observation)
      .filter((row): row is WatchRow => !('type' in row && row.type === 'observation'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function writeRows(path: string, rows: WatchRow[], maxObservations: number, added?: Observation): void {
  let history: Observation[] = [];
  try {
    const previous = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
    for (const line of previous) {
      const entry = JSON.parse(line) as WatchRow | Observation;
      if ('type' in entry && entry.type === 'observation') history.push(entry);
      else if ('observations' in entry) history.push(...(entry.observations ?? []).map(observation => ({ ...observation, type: 'observation' as const })));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (added) history.push(added);
  const seen = new Map<string, number>();
  history = history.reverse().filter(observation => {
    const count = seen.get(observation.id) ?? 0;
    if (count >= maxObservations) return false;
    seen.set(observation.id, count + 1);
    return true;
  }).reverse();
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, [...rows.map(({ observations: _legacy, ...row }) => row), ...history]
      .map(row => JSON.stringify(row) + '\n').join(''), { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function matches(condition: Condition, value: string, previous?: string): boolean {
  if (condition.kind === 'changed') return previous !== undefined && previous !== value;
  const contains = value.includes(condition.text);
  return condition.kind === 'contains' ? contains : !contains;
}

export function createWatchPromise(deps: {
  stateDir?: string;
  now?: () => Date;
  ledger?: Pick<DecisionLedger, 'raiseOnce'>;
} = {}) {
  const stateDir = deps.stateDir ?? elanousStateRoot();
  const root = join(stateDir, 'watch-promises');
  const ledger = deps.ledger ?? new DecisionLedger({ stateDir });
  const policy = watchPromisePolicy();

  function record(input: WatchInput) {
    if (!/^[a-zA-Z0-9_-]+$/.test(input.owner)) throw new Error('Invalid watch owner');
    const now = (deps.now ?? (() => new Date()))().getTime();
    const until = Math.min(input.until.getTime(), now + policy.maxLifetime * minute);
    if (!Number.isFinite(until) || until <= now) throw new Error('Watch expiry must be in the future');
    if (!Number.isSafeInteger(input.every) || input.every < 1) throw new Error('Watch interval must be positive whole minutes');
    const every = Math.max(input.every, policy.minEvery);
    const target: Target = 'url' in input.target ? { url: new URL(input.target.url).href } : { command: [...input.target.command] };
    if ('url' in target) {
      const url = new URL(target.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Expected an HTTP(S) URL without credentials');
    } else if (!target.command[0]?.trim()) {
      throw new Error('Expected a command executable');
    }
    const condition: Condition = input.condition.kind === 'changed' ? { kind: 'changed' }
      : { kind: input.condition.kind, text: input.condition.text };
    if (condition.kind !== 'changed' && !condition.text) throw new Error('Watch text must be nonempty');

    mkdirSync(root, { recursive: true, mode: 0o700 });
    const path = join(root, `${input.owner}.jsonl`);
    return withFileLockSync(`${path}.lock`, () => {
      const rows = readRows(path);
      const active = rows.filter(row => row.status === 'active' && (row.until > now || row.pending));
      const existing = active.find(row => JSON.stringify([row.target, row.condition]) === JSON.stringify([target, condition]));
      if (existing) return receipt(existing);
      if (active.length >= policy.maxActive) throw new Error('Active watch limit reached');
      const row: WatchRow = { id: randomUUID(), owner: input.owner, ...(input.sessionId ? { sessionId: input.sessionId } : {}), target, condition, every, until, nextAt: now + every * minute, status: 'active' };
      writeRows(path, [...rows, row], policy.maxObservations);
      return receipt(row);
    });
  }

  function ownerPath(owner: string) {
    if (!/^[a-zA-Z0-9_-]+$/.test(owner)) throw new Error('Invalid watch owner');
    return join(root, `${owner}.jsonl`);
  }

  function list(owner: string) {
    return readRows(ownerPath(owner)).map(({ previous: _previous, pending: _pending, ...row }) => row);
  }

  function stop(owner: string, target: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const path = ownerPath(owner);
    return withFileLockSync(`${path}.lock`, () => {
      const rows = readRows(path);
      const row = rows.find(r => r.status === 'active' && (r.id === target || ('url' in r.target && r.target.url === target)));
      if (!row) return false;
      row.status = 'stopped';
      delete row.pending;
      writeRows(path, rows, policy.maxObservations);
      return true;
    });
  }

  function receipt(row: WatchRow) {
    return { id: row.id, every: row.every, until: new Date(row.until).toISOString(),
      message: `I'll keep checking every ${row.every} min and tell you when it changes.` };
  }

  /** False = the person stopped this watch (or it is gone) since the patrol read it. Their stop stays. */
  function save(path: string, row: WatchRow, observation?: Observation): boolean {
    return withFileLockSync(`${path}.lock`, () => {
      const rows = readRows(path);
      if (!rows.some(current => current.id === row.id && current.status === 'active')) return false;
      writeRows(path, rows.map(current => current.id === row.id ? row : current), policy.maxObservations, observation);
      return true;
    });
  }

  async function patrolOnce(now: Date, probe: WatchProbe) {
    const at = now.getTime();
    if (!Number.isFinite(at)) throw new Error('Invalid watch tick time');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const lock = await acquireLockAsync(join(root, 'patrol.lock'), { breakDeadHolder: true });
    const counts = { probed: 0, fired: 0, handoff: 0, expired: 0, cardErrors: 0, observations: [] as string[] };
    const quiet = policy.isQuiet(now);
    const commit = (path: string, row: WatchRow, observation?: Observation) => {
      if (!lock.stillHeld()) throw new Error('Watch patrol lost its lock');
      const saved = save(path, row, observation);
      if (!saved) debug.log('watch.promise', 'stopped-meanwhile', { id: row.id, owner: row.owner });
      return saved;
    };
    try {
      for (const file of readdirSync(root).filter(name => name.endsWith('.jsonl'))) {
        const path = join(root, file);
        for (const { id } of readRows(path)) {
          // Read again for each watch: a check of the one before may have taken long enough for a stop.
          const row = readRows(path).find(current => current.id === id);
          if (row?.status !== 'active') continue;
          if (!row.pending && row.until <= at) {
            if (commit(path, { ...row, status: 'expired' })) counts.expired++;
            continue;
          }
          if (quiet) continue;
          if (!row.pending) {
            if (row.nextAt > at) continue;
            counts.probed++;
            row.nextAt = at + row.every * minute;
            let matched = false;
            const digest = createHash('sha256');
            try {
              const value = await probe(row.target);
              matched = matches(row.condition, value, row.previous);
              if (matched) row.pending = { outcome: 'changed', at };
              row.previous = value;
              digest.update('ok:').update(value);
            } catch {
              row.pending = { outcome: 'handoff', at };
              digest.update('probe-failed');
            }
            const observation: Observation = { type: 'observation', id: row.id, at, matched, digest: digest.digest('hex').slice(0, 12) };
            if (!commit(path, row, observation)) continue;
            counts.observations.push(observation.id);
            debug.log('watch.promise', 'observation', observation);
          }
          if (row.pending) {
            const { outcome } = row.pending;
            let decisionId: string;
            try {
              decisionId = publish(row, row.pending, ledger);
              if (row.sessionId) {
                const sessions = deps.stateDir ? join(stateDir, 'sessions') : sessionRoot();
                const ref = `watch-promise:${row.id}`;
                withFileLockSync(join(root, `${row.id}.delivery.lock`), () => {
                  const session = loadSession(row.sessionId!, sessions);
                  if (!session) throw new Error('Watch chat session no longer exists');
                  if (!session.messages.some(message => message.toolCallId === ref)) {
                    const target = 'url' in row.target ? row.target.url : row.target.command[0];
                    const content = outcome === 'changed'
                      ? `Your watch changed: ${target}`
                      : `I could not check ${target}. It may require a login or be unavailable. Please help me access it and start a new watch.`;
                    appendMessage(row.sessionId!, { role: 'assistant', content, ts: new Date(row.pending!.at).toISOString(), toolCallId: ref }, sessions);
                  }
                });
              }
            } catch {
              counts.cardErrors++;
              debug.log('watch.promise', 'card-write-failed', { id: row.id, owner: row.owner, outcome }, { level: 'warn' });
              continue;
            }
            delete row.pending;
            row.status = outcome === 'changed' ? 'fired' : 'handoff';
            if (commit(path, { ...row, decisionId })) counts[row.status]++;
          }
        }
      }
      return counts;
    } finally {
      lock.release();
      debug.log('watch.promise', 'tick', { at, quiet, ...counts });
    }
  }

  return { record, list, stop, patrolOnce };
}

function publish(row: WatchRow, pending: NonNullable<WatchRow['pending']>, ledger: Pick<DecisionLedger, 'raiseOnce'>): string {
  const ref = `watch-promise:${row.id}`;
  const policy = hitlPolicy();
  const tier = 'delegated';
  const changed = pending.outcome === 'changed';
  const input: RaiseInput = {
    title: changed ? 'Your watch condition was met' : 'Your watch needs your help',
    category: 'other',
    scqa: {
      s: `Watch for ${row.owner}`,
      c: changed ? 'The latest check matched your condition.' : 'The check failed. Open the target to investigate and restart the watch when it is available.',
      a: ('url' in row.target ? row.target.url : row.target.command[0]).slice(0, 200),
    },
    options: [
      { key: 'a', label: 'Acknowledge', consequence: 'Close this card' },
      { key: 'b', label: 'Dismiss', consequence: 'Close this card' },
    ],
    recommendation: { option: 'a', why: 'The watch has stopped checking.' },
    raisedBy: { agent: 'watch-promise' },
    refs: [ref, tierRef(tier)],
    raisedAt: new Date(pending.at).toISOString(),
    dueAt: new Date(pending.at + (policy.ask.dueMin[tier] ?? 0) * minute).toISOString(),
  };
  return ledger.raiseOnce(input, ref).id;
}

export function liveWatchProbe(timeoutMs: number): WatchProbe {
  return async target => {
    const signal = AbortSignal.timeout(timeoutMs);
    if ('url' in target) {
      const response = await fetch(target.url, { signal, redirect: 'manual' });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Watch probe returned HTTP ${response.status}`);
      }
      return response.text();
    }
    const child = Bun.spawn(target.command, { signal, env: {}, stdin: 'ignore', stderr: 'ignore', stdout: 'pipe' });
    const [value, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (code !== 0 || signal.aborted) throw new Error('Watch command failed');
    return value;
  };
}

export function addWatch(targetArg: string, options: { when: string; every?: string; until?: string }) {
  let target: Target;
  if (targetArg.startsWith('[')) {
    const argv: unknown = JSON.parse(targetArg);
    if (!Array.isArray(argv) || !argv.length || !argv.every(arg => typeof arg === 'string')) {
      throw new Error('Expected a nonempty JSON array of command arguments');
    }
    target = { command: [argv[0], ...argv.slice(1)] };
  } else {
    target = { url: targetArg };
  }

  let condition: Condition;
  if (options.when === 'changed') {
    condition = { kind: 'changed' };
  } else {
    const separator = options.when.indexOf(':');
    const kind = options.when.slice(0, separator);
    if (separator < 0 || (kind !== 'contains' && kind !== 'not-contains')) {
      throw new Error('Expected changed, contains:<text>, or not-contains:<text>');
    }
    condition = { kind, text: options.when.slice(separator + 1) };
  }

  const policy = watchPromisePolicy();
  const now = new Date();
  return createWatchPromise({ now: () => now }).record({
    owner: `uid-${userInfo().uid}`,
    target,
    condition,
    every: options.every === undefined ? policy.minEvery : Number(options.every),
    until: options.until === undefined ? new Date(now.getTime() + policy.maxLifetime * minute) : new Date(options.until),
  });
}

// The existing scheduler invokes this module once per tick. No top-level await: the chat tools load this module with require().
async function main(): Promise<void> {
  const policy = watchPromisePolicy();
  switch (process.argv[2]) {
    case 'install': {
      const { runSchedule } = await import('../../cli/schedule-cli.js');
      const { repoRoot } = await import('../../domains/schedule-registry.js');
      const cronArg = (value: string) => {
        if (/[\r\n]/.test(value)) throw new Error('Invalid path for watch patrol schedule');
        return "'" + value.replaceAll("'", "'\\''").replaceAll('%', '\\%') + "'";
      };
      await runSchedule('create', {
        cron: policy.cron,
        command: `cd ${cronArg(repoRoot())} && ${cronArg(process.execPath)} src/kit/watch-promise/index.ts tick >> /tmp/watch-promise.log 2>&1`,
      });
      break;
    }
    case 'tick': {
      const result = await createWatchPromise().patrolOnce(new Date(), liveWatchProbe(policy.timeoutMs));
      console.log(JSON.stringify(result));
      if (result.cardErrors) process.exitCode = 1;
      break;
    }
    default:
      throw new Error('Usage: bun src/kit/watch-promise/index.ts <install|tick>');
  }
}

if (import.meta.main) void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
