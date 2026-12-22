// UNION-SPEC §6. One shared state root per universe. Only the lease holder writes
// observations or calls engine ports. No timers, process creation or in-memory authority.
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { runLockedTick } from '../tick-lock/locked-tick.js';
import { loadBodyPickPolicy, pickBody, type BodyManifestRow, type BodyPickRow } from '../../worker/body-picker.js';
import { relayReason, type RelayRisk } from '../../worker/subagent-relay.js';
import { loadMapReducePolicy, splitShards, type Shard, type ShardRow } from '../../worker/map-reduce.js';
import { loadUnionPolicy, type UnionSpec } from './schema.js';

type Failure = 'infra' | 'isolation' | 'content';
export type Observation = { gbHours: number } & (
  | { state: 'running'; risk?: RelayRisk }
  | { state: 'ok'; output: string }
  | { state: 'failed'; class: Failure; reason: string });
export type Member = Shard & { pool: string };
type Run = { member: string; runId: string; pick: BodyPickRow };
type Event =
  | { kind: 'opened'; fingerprint: string }
  | ({ kind: 'picked' } & Run)
  | { kind: 'started' | 'parked'; runId: string }
  | { kind: 'observed'; runId: string; fact: Observation }
  | { kind: 'baton'; runId: string; reason: string }
  | { kind: 'hold'; reason: string }
  | { kind: 'stopping' | 'stopped'; reason: string; owner: string; failed: string[] }
  | { kind: 'reducing'; key: string; rows: ShardRow[] }
  | { kind: 'done'; key: string; output: unknown };
export type UnionEvent = Event & { union: string; at: number };
export interface UnionPorts {
  owner: string;
  now(): number;
  // Fresh guardian advertisements, free density slots, subscription window and resolved brain tier.
  world(): { manifest: BodyManifestRow[]; room: number; share: number; brains: Record<string, string[]> };
  // Cumulative cost per run. 'infra' means confirmed loss/preemption, never a missing sample.
  // null certifies that a picked intent never started.
  observe(run: Run): Promise<Observation | null>;
  // Effects must deduplicate by runId/key across crash replay. park fences even a pending
  // launch, releases leases and reaps descendants. relay keeps the logical run address.
  start(run: Run, member: Member): Promise<void>;
  relay(run: Run, reason: string): Promise<void>;
  park(run: Run): Promise<void>;
  reduce(key: string, rows: ShardRow[]): Promise<unknown>;
}

// Other pattern compilers supply their stable members through the same door.
export function mapMembers({ spec: { topology: t } }: UnionSpec): Member[] {
  if (t.pattern !== 'map-reduce') throw new Error('Expected compiled Union members');
  const policy = loadMapReducePolicy(), { over, shardSize, maxShards, body } = t.map;
  const result = splitShards({ ...over, strategy: over.groups ? 'groups' : 'items' }, {
    ...policy, split: { ...policy.split, shardSize: shardSize ?? policy.split.shardSize,
      maxShards: Math.min(maxShards, policy.split.maxShards) },
  });
  if ('error' in result) throw new Error(result.error);
  return result.shards.map(s => ({ ...s, pool: body }));
}

export function reconcileUnion(root: string, doc: UnionSpec, io: UnionPorts,
  options: { cancel?: boolean; members?: Member[] } = {}) {
  const union = doc.metadata.name, spec = doc.spec, { budgets, failure } = spec;
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  const home = join(root, 'unions', hash(union));
  return runLockedTick(home, async () => {
    const db = new Database(join(home, 'ledger.sqlite'));
    try {
      db.exec('CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, row TEXT NOT NULL)');
      const log = db.query<{ row: string }, []>('SELECT row FROM events ORDER BY seq').all()
        .map(({ row }) => JSON.parse(row) as UnionEvent);
      const append = (event: Event) => {
        const row = { ...event, union, at: io.now() };
        db.run('INSERT INTO events(row) VALUES (?)', [JSON.stringify(row)]);
        log.push(row);
      };
      const report = () => ({ at: new Date(io.now()).toISOString(), last: log.at(-1)! });
      const members = options.members ?? mapMembers(doc);
      if (!io.owner.trim() || !members.length || new Set(members.map(m => m.id)).size !== members.length ||
          members.some(m => !m.id || !Object.hasOwn(spec.bodies, m.pool))) throw new Error('Invalid Union plan or owner');
      const fingerprint = hash(JSON.stringify([doc, members]));
      if (!log.length) append({ kind: 'opened', fingerprint });
      const first = log[0]!;
      if (first.kind !== 'opened' || first.fingerprint !== fingerprint) throw new Error('Union plan changed');
      const last = log.at(-1)!;
      if (last.kind === 'done' || last.kind === 'stopped') return report();
      const finish = async (key: string, rows: ShardRow[]) => {
        append({ kind: 'done', key, output: await io.reduce(key, rows) });
        return report();
      };
      if (last.kind === 'reducing') return await finish(last.key, last.rows);

      const runs: Run[] = [], facts = new Map<string, Observation>(), started = new Set<string>();
      const parked = new Set<string>(), relayed = new Set<string>();
      for (const e of log) {
        if (e.kind === 'picked') runs.push(e);
        if (e.kind === 'observed') facts.set(e.runId, e.fact);
        if (e.kind === 'started') started.add(e.runId);
        if (e.kind === 'parked') parked.add(e.runId);
        if (e.kind === 'baton') relayed.add(e.runId);
      }
      const live = (r: Run) => !parked.has(r.runId) && (!facts.has(r.runId) || facts.get(r.runId)?.state === 'running');
      const park = async (r: Run) => {
        await io.park(r);
        append({ kind: 'parked', runId: r.runId });
        parked.add(r.runId);
      };
      const stopping = log.find(e => e.kind === 'stopping');
      const stop = async (reason: string, failed: string[] = []) => {
        const owner = stopping?.kind === 'stopping' ? stopping.owner : io.owner;
        if (!stopping) append({ kind: 'stopping', reason, owner, failed });
        for (const r of runs.filter(live)) await park(r);
        append({ kind: 'stopped', reason, owner, failed });
        return report();
      };
      if (stopping?.kind === 'stopping') return await stop(stopping.reason, stopping.failed);
      const deadline = first.at + parseInt(budgets.wall, 10);
      if (options.cancel || io.now() >= deadline) return await stop(options.cancel ? 'cancelled' : 'wall');

      // Collect every completion before admission so a later member's cost gates earlier retries.
      for (const r of runs.filter(live)) {
        const { runId } = r;
        const fact = await io.observe(r);
        if (!fact) {
          if (started.has(runId)) throw new Error('Missing Union observation');
          await park(r);
          continue;
        }
        if (!started.has(runId)) {
          append({ kind: 'started', runId });
          started.add(runId);
        }
        if (!Number.isFinite(fact.gbHours) || fact.gbHours < (facts.get(runId)?.gbHours ?? 0))
          throw new Error('Invalid cumulative Union cost');
        if (JSON.stringify(fact) !== JSON.stringify(facts.get(runId))) append({ kind: 'observed', runId, fact });
        facts.set(runId, fact);
      }
      const rows: ShardRow[] = [], pending: Member[] = [], failed: string[] = [];
      for (const m of members) {
        const history = runs.filter(r => r.member === m.id), r = history.at(-1);
        if (!r || parked.has(r.runId)) { pending.push(m); continue; }
        const f = facts.get(r.runId);
        if (!f) { pending.push(m); continue; }
        if (f.state === 'running') continue;
        if (f.state === 'failed') {
          const count = history.filter(h => {
            const old = facts.get(h.runId);
            return old?.state === 'failed' && old.class === f.class;
          }).length;
          if (count <= (f.class === 'isolation' ? failure.ladderUp : failure.retry)) { pending.push(m); continue; }
          failed.push(m.id);
        }
        rows.push({ shard: m.id, ok: f.state === 'ok', output: f.state === 'ok' ? f.output : f.reason,
          ranOn: r.pick.host, attempts: history.length });
      }
      if (failed.length && failure.partial !== 'pass') return await stop(failure.partial ?? 'refuse', failed);
      if (io.now() >= deadline) return await stop('wall');
      if (rows.length === members.length) {
        const key = union + ':reduce';
        append({ kind: 'reducing', key, rows });
        return await finish(key, rows);
      }
      const spent = [...facts.values()].reduce((n, f) => n + f.gbHours, 0);
      const hold = (reason: string) => {
        const prev = log.at(-1);
        if (prev?.kind !== 'hold' || prev.reason !== reason) append({ kind: 'hold', reason });
        return report();
      };
      const limit = (share: number) => spent >= budgets.gbHours ? 'gbHours'
        : !Number.isFinite(share) || share < 0 || share >= budgets.pace.maxShare ? 'pace' : null;
      for (const r of runs.filter(live)) {
        const f = facts.get(r.runId);
        if (f?.state !== 'running' || !failure.relay || !r.pick.relay || relayed.has(r.runId)) continue;
        const reason = f.risk && relayReason(f.risk, root);
        if (reason && !limit(io.world().share)) {
          await io.relay(r, reason);
          append({ kind: 'baton', runId: r.runId, reason });
        }
      }
      const policy = loadUnionPolicy(), picker = loadBodyPickPolicy();
      let slots = budgets.members - runs.filter(r => live(r) && started.has(r.runId)).length;
      let room = io.world().room;
      for (const m of pending) {
        if (io.now() >= deadline) return await stop('wall');
        const world = io.world(), reason = limit(world.share);
        if (reason) return hold(reason);
        if (slots <= 0) return hold('members');
        room = Math.min(room, world.room);
        if (!Number.isInteger(room) || room <= 0) return hold('density');
        const history = runs.filter(r => r.member === m.id);
        let run = history.at(-1);
        if (!run || !live(run)) {
          const avoid = new Set<string>();
          let failedLevel: number | undefined;
          for (const h of history) {
            const f = facts.get(h.runId);
            if (f?.state !== 'failed') continue;
            if (f.class === 'infra') avoid.add(h.pick.host);
            if (f.class === 'isolation') failedLevel = h.pick.level;
          }
          const { needs, only } = spec.bodies[m.pool]!, spot = spec.placement?.spot;
          const manifest = world.manifest.filter(b => !only || only.some(k => policy.bodyKinds[k] === b.body)).map(b => {
            const c = b.capability;
            return { ...b, capability: c && { ...c,
              brains: c.brains.filter(x => !needs.brain || world.brains[needs.brain]?.includes(x)),
              levels: c.levels.filter(l => !needs.level || l >= policy.levels[needs.level]),
              hosts: c.hosts.filter(h => !avoid.has(h.host) && (spot === 'only' ? h.spot : spot !== 'avoid' || !h.spot)),
            } };
          });
          let pick: BodyPickRow;
          try {
            pick = pickBody(manifest, { ...needs, failedLevel, tools: needs.tools ?? [], os: needs.os === 'any' ? undefined : needs.os,
              paths: spec.scope?.paths ?? [], risk: spec.scope?.risk ?? 'low', expectedMs: deadline - io.now() },
              picker, runs.map(r => r.pick), io.now());
          } catch (e) {
            if (e instanceof Error && e.message.startsWith('No capable body')) return await stop(e.message, [m.id]);
            throw e;
          }
          run = { member: m.id, runId: JSON.stringify([union, m.id, history.length]), pick };
          append({ kind: 'picked', ...run });
          runs.push(run);
        }
        await io.start(run, m);
        append({ kind: 'started', runId: run.runId });
        started.add(run.runId);
        slots--; room--;
      }
      return report();
    } finally { db.close(); }
  }, () => new Date(io.now()));
}

// The apply caller owns cadence. Bind only trusted engine ports, never executable YAML input.
export async function runUnionTick(...args: Parameters<typeof reconcileUnion>) {
  const { runGraph } = await import('../../graph-runner/runner.js');
  let result: Awaited<ReturnType<typeof reconcileUnion>> | undefined;
  const state = await runGraph(join(import.meta.dir, '../../../graphs/triggers/union-reconcile.yaml'), {
    quiet: true, deps: { root: args[0], inProcessHandlers: {
      'union-reconcile': async () => {
        result = await reconcileUnion(...args);
        return { ok: true, outcome: 'ok' };
      },
    } },
  });
  if (state.status !== 'done' || !result) throw new Error('Union tick failed: ' + state.runId);
  return result;
}
