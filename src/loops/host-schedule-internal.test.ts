// HOST-SCHEDULE-INTERNAL — the host schedule inside elanous (내부 문서 `HOST-SCHEDULE-INTERNAL`).
// Expectations are independent literals (rule 11): hosts, crons, counts and texts are written out, not derived from the code.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, triggersForEvent, listTriggers,
  type HqTickGate, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';
import { evaluatePredicate, parsePredicate, type ConditionProbes } from './trigger-conditions.js';
import { appendTriggerEvent } from './trigger-events.js';
import { loadTriggerPulsePolicy, pulseCommand, pulseDecision, tickIsStale } from './trigger-pulse.js';
import { candidateGraphId, candidateTriggerYaml, classifyCrontab, loadHostSchedulePolicy, unwrapFence } from './host-schedule-migrate.js';
import { cronFenceVerdict, hqFenceAudit } from '../hq/fence-audit.js';
import { tickGateFrom } from '../hq/tick-gate.js';

const REPO = resolve(import.meta.dir, '../..');
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'host-schedule-')); mkdirSync(join(dir, 'seat'), { recursive: true }); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function decl(graphId: string, extra: Partial<TriggerDecl> = {}): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'OP', cron: '* * * * *',
    goal: { kind: 'file-mtime', path: `{stateRoot}/${graphId}.stamp` }, goalDeadlineMin: 15, maxAttempts: 2, backoffSec: [60],
    cutoverAfter: 0, staleAfterMin: 10, ...extra };
}

describe('scope: hq share moves with the lease in one tick · host share keeps running everywhere', () => {
  test('lease hosth → hostb: hq trigger runs only on the holder, host trigger on both', async () => {
    const lease = { holder: 'hosth', generation: 7 };
    let clock = new Date('2026-12-01T01:00:10Z');
    const calls: string[] = [];
    const host = (me: string): { db: Database; deps: TriggerTickDeps } => {
      const db = openTriggerRegistry(join(dir, me));
      registerTrigger(db, decl('hq-feed-sync'));
      registerTrigger(db, decl('host-wt-hygiene', { scope: 'host' }));
      return { db, deps: {
        now: () => clock, vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, me) },
        runGraph: async (row, input, runId) => { calls.push(`${me}:${row.graphId}:${input.window}`); return { status: 'done', runId }; },
        postCard: async () => 'card', scheduleAction: async () => {},
        hqGate: (): HqTickGate => lease.holder === me ? { run: true, reason: 'holder', holder: me, generation: lease.generation }
          : { run: false, reason: 'not-holder', holder: lease.holder, generation: lease.generation },
      } };
    };
    const hosth = host('hosth'); const hostb = host('hostb');
    try {
      await tickTriggers(hosth.db, hosth.deps);
      const fenced = await tickTriggers(hostb.db, hostb.deps);
      expect(calls.sort()).toEqual([
        'hostb:host-wt-hygiene:2026-12-01T01:00:00.000Z',
        'hosth:host-wt-hygiene:2026-12-01T01:00:00.000Z',
        'hosth:hq-feed-sync:2026-12-01T01:00:00.000Z',
      ]);
      expect(fenced.find(e => e.event === 'hq-fenced')?.detail).toBe('1 hq-scoped trigger(s) left to the HQ — not-holder (holder hosth gen 7)');

      // the arbiter promotes hostb (generation 8) — the next tick moves the whole hq share at once
      lease.holder = 'hostb'; lease.generation = 8;
      calls.length = 0; clock = new Date('2026-12-01T01:01:10Z');
      const old = await tickTriggers(hosth.db, hosth.deps);
      await tickTriggers(hostb.db, hostb.deps);
      expect(calls.sort()).toEqual([
        'hostb:host-wt-hygiene:2026-12-01T01:01:00.000Z',
        'hostb:hq-feed-sync:2026-12-01T01:01:00.000Z',
        'hosth:host-wt-hygiene:2026-12-01T01:01:00.000Z',
      ]);
      expect(old.find(e => e.event === 'hq-fenced')?.detail).toBe('1 hq-scoped trigger(s) left to the HQ — not-holder (holder hostb gen 8)');
    } finally { hosth.db.close(); hostb.db.close(); }
  });

  test('a gate that throws fails closed for the hq share only; no gate = single host runs everything', async () => {
    const db = openTriggerRegistry(join(dir, 'one'));
    try {
      registerTrigger(db, decl('hq-a')); registerTrigger(db, decl('host-b', { scope: 'host' }));
      const ran: string[] = [];
      const base = { now: () => new Date('2026-12-01T02:00:05Z'), vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, 'one') },
        runGraph: async (row: TriggerDecl, _i: unknown, runId: string) => { ran.push(row.graphId); return { status: 'done', runId }; },
        postCard: async () => 'card', scheduleAction: async () => {} } as unknown as TriggerTickDeps;
      const ev = await tickTriggers(db, { ...base, hqGate: () => { throw new Error('arbiter ssh refused'); } });
      expect(ran).toEqual(['host-b']);
      expect(ev.find(e => e.event === 'hq-fenced')?.detail).toBe('1 hq-scoped trigger(s) left to the HQ — gate-error: arbiter ssh refused');
      ran.length = 0;
      const base2 = { ...base, now: () => new Date('2026-12-01T02:01:05Z') };
      await tickTriggers(db, base2);
      expect(ran.sort()).toEqual(['host-b', 'hq-a']);
    } finally { db.close(); }
  });

  test('unconfigured HQ = run all; configured = the fence decision', () => {
    expect(tickGateFrom(undefined, () => { throw new Error('never asked'); })).toEqual({ run: true, reason: 'hq-unconfigured' });
    expect(tickGateFrom({ arbiter: 'gcp-dream' }, () => ({ run: false, reason: 'not-holder', holder: 'hosth', generation: 3 })))
      .toEqual({ run: false, reason: 'not-holder', holder: 'hosth', generation: 3 });
  });

  test('loop.scope is read from YAML: host kept · hq omitted (sha unchanged) · anything else refused', () => {
    const write = (scope: string | null) => {
      const file = join(dir, `t-${scope ?? 'none'}.yaml`);
      writeFileSync(file, `graph_id: t-${scope ?? 'none'}\nloop:\n  owner: OP\n${scope ? `  scope: ${scope}\n` : ''}  trigger: { cron: '*/5 * * * *' }\n  goal: { kind: file-mtime, path: '/tmp/x' }\n`);
      return file;
    };
    expect(readTriggerDecl(write('host'), dir).scope).toBe('host');
    expect('scope' in readTriggerDecl(write('hq'), dir)).toBe(false);
    expect('scope' in readTriggerDecl(write(null), dir)).toBe(false);
    expect(() => readTriggerDecl(write('everywhere'), dir)).toThrow('loop.scope must be hq | host');
  });
});

describe('condition: threshold held for a while (OP 수신/h > 20 지속 15분)', () => {
  test('fires once per episode after the hold, re-arms after it clears', async () => {
    const parsed = parsePredicate({ kind: 'threshold', name: 'op-inbox-per-hour', quantity: { json: '/state/op-inbox.json', field: 'perHour' }, above: 20, for_min: 15 });
    expect(parsed).toEqual({ kind: 'threshold', name: 'op-inbox-per-hour', quantity: { json: '/state/op-inbox.json', field: 'perHour' }, op: 'above', bound: 20, forMin: 15 });
    let now = new Date('2026-12-01T10:00:00Z'); let perHour = 21;
    const probes = { now: () => now, readJson: () => ({ perHour }) } as unknown as ConditionProbes;
    const memo: Record<string, unknown> = {};
    const at = async (iso: string, v: number) => { now = new Date(iso); perHour = v; return evaluatePredicate(parsed, probes, { expand: s => s, sinceIso: iso, memo }); };
    expect((await at('2026-12-01T10:00:00Z', 21)).met).toBe(false);
    expect((await at('2026-12-01T10:10:00Z', 25)).met).toBe(false);
    const hit = await at('2026-12-01T10:15:00Z', 22);
    expect(hit).toMatchObject({ met: true, key: 'threshold:op-inbox-per-hour@2026-12-01T10:00:00.000Z' });
    expect((await at('2026-12-01T10:16:00Z', 30)).key).toBe('threshold:op-inbox-per-hour@2026-12-01T10:00:00.000Z');
    expect((await at('2026-12-01T10:17:00Z', 5)).met).toBe(false);
    const again = await at('2026-12-01T10:18:00Z', 40);
    expect(again).toMatchObject({ met: false, key: 'threshold:op-inbox-per-hour@2026-12-01T10:18:00.000Z' });
  });

  test('exactly one bound is required', () => {
    expect(() => parsePredicate({ kind: 'threshold', quantity: { json: '/a', field: 'b' }, above: 1, below: 2 })).toThrow('exactly one of above | at_least | below | at_most');
  });
});

describe('event door: emit → the waiting triggers, newest event is a new edge', () => {
  test('triggersForEvent picks the triggers whose event atom matches · two emits = two keys', async () => {
    const ledger = join(dir, 'state', 'loops', 'trigger-events.jsonl');
    const db = openTriggerRegistry(join(dir, 'state'));
    try {
      const cond = (topic: string) => ({ condition: { predicate: parsePredicate({ kind: 'event', ledger: '{stateRoot}/loops/trigger-events.jsonl', match: { topic } }), cooldownMin: 0, onMaxWait: 'fire' as const } });
      const { cron: _c, ...noCron } = decl('x');
      registerTrigger(db, { ...noCron, graphId: 'repair-lane', ...cond('land.refused') });
      registerTrigger(db, { ...noCron, graphId: 'rail-follow', ...cond('rail.done') });
      const first = appendTriggerEvent(ledger, 'land.refused', { pr: 41200, head: 'abc123' }, new Date('2026-12-01T11:00:00Z'));
      const expand = (s: string) => s.replaceAll('{stateRoot}', join(dir, 'state'));
      expect(triggersForEvent(listTriggers(db), ledger, first, expand)).toEqual(['repair-lane']);
      const probes = { now: () => new Date('2026-12-01T11:00:30Z'), readLines: (p: string) => readFileSync(p, 'utf8').trim().split('\n') } as unknown as ConditionProbes;
      const atom = parsePredicate({ kind: 'event', ledger, match: { topic: 'land.refused' } });
      const k1 = (await evaluatePredicate(atom, probes, { expand, sinceIso: '2026-12-01T00:00:00Z' })).key;
      const second = appendTriggerEvent(ledger, 'land.refused', { pr: 41200, head: 'abc123' }, new Date('2026-12-01T11:05:00Z'));
      const k2 = (await evaluatePredicate(atom, probes, { expand, sinceIso: '2026-12-01T00:00:00Z' })).key;
      expect(k1).toBe(`event:${ledger}#${first.id}`);
      expect(k2).toBe(`event:${ledger}#${second.id}`);
      expect(() => appendTriggerEvent(ledger, 'Bad Topic', {})).toThrow('event topic must match');
      expect(() => appendTriggerEvent(ledger, 'ok.topic', { at: 'x' })).toThrow('event field at is reserved');
    } finally { db.close(); }
  });
});

describe('beat: the nexus daemon ticks · the crontab line is only the safety net', () => {
  test('policy numbers and the daemon command', () => {
    expect(loadTriggerPulsePolicy()).toEqual({ everySec: 60, minGapSec: 50, crontabIfStaleSec: 100 });
    expect(pulseCommand('cd /r && bun bin/elanous.mjs loop trigger tick --state-root /s --if-stale 100 --json >/dev/null 2>&1 # elanous-loop=graph-trigger-tick'))
      .toBe('cd /r && bun bin/elanous.mjs loop trigger tick --state-root /s --json >/dev/null 2>&1 # elanous-loop=graph-trigger-tick');
  });

  test('daemon beats every minute; cron (*/2 · --if-stale 100) skips while it lives and ticks once it dies', () => {
    const t = (s: number) => new Date(Date.parse('2026-12-01T12:00:00Z') + s * 1000);
    let lastBeat: string | null = null;
    const log: string[] = [];
    const daemon = (s: number) => {
      const d = pulseDecision({ installed: true, inFlight: false, lastBeatAt: lastBeat, now: t(s), minGapSec: 50 });
      if (d === 'run') { lastBeat = t(s).toISOString(); log.push(`${s}:daemon`); } else log.push(`${s}:daemon-${d}`);
    };
    const cron = (s: number) => {
      if (tickIsStale(lastBeat, t(s), 100)) { lastBeat = t(s).toISOString(); log.push(`${s}:cron`); } else log.push(`${s}:cron-skip`);
    };
    daemon(0); daemon(60); cron(120); daemon(120); // the cron line reaches the minute first: a 60 s old beat → skip
    // the daemon dies after its 120 s beat
    cron(240); cron(360);
    expect(log).toEqual(['0:daemon', '60:daemon', '120:cron-skip', '120:daemon', '240:cron', '360:cron']);
    expect(pulseDecision({ installed: false, inFlight: false, lastBeatAt: null, now: t(0), minGapSec: 50 })).toBe('not-installed');
    expect(pulseDecision({ installed: true, inFlight: true, lastBeatAt: null, now: t(0), minGapSec: 50 })).toBe('in-flight');
  });
});

describe('transfer ③: the tick line + heartbeat + zero unfenced HQ crons passes', () => {
  const tick = '*/2 * * * * cd /r && /b/bun bin/elanous.mjs loop trigger tick --state-root /s --if-stale 100 --json >/dev/null 2>&1 # elanous-loop=graph-trigger-tick';
  const hb = '*/10 * * * * cd /r && /b/bun bin/elanous.mjs --config-dir /c hq heartbeat >> /tmp/hb.log 2>&1';
  test('verdicts', () => {
    expect(cronFenceVerdict(`${tick}\n${hb}\n`, [])).toMatchObject({ ok: true, measurement: 'unfenced=0 heartbeat=true tick=true lineFenced=false' });
    expect(cronFenceVerdict(`${tick}\n`, [])).toMatchObject({ ok: false, measurement: 'unfenced=0 heartbeat=false tick=true lineFenced=false' });
    expect(cronFenceVerdict(`${hb}\n*/5 * * * * /h/.elanous/bin/hq-fence cron 'bash /x/backup.sh t1'\n`, [])).toMatchObject({ ok: true, measurement: 'unfenced=0 heartbeat=true tick=false lineFenced=true' });
    expect(cronFenceVerdict(`${tick}\n${hb}\n`, [{ raw: '* * * * * python3 relay.py' }])).toMatchObject({ ok: false, unfenced: 1 });
  });
  test('fence-audit: the tick line is self-fenced (not reported) · a bare writer still is', () => {
    expect(hqFenceAudit({ read: () => `${tick}\n${hb}\n`, loops: () => [], log: () => {} })).toEqual([]);
    const bare = hqFenceAudit({ read: () => `${tick}\n* * * * * /usr/bin/python3 /h/seat-state/K/tools/remote-inbox-relay.py\n`, loops: () => [], log: () => {} });
    expect(bare.map(r => r.cron)).toEqual(['* * * * *']);
  });
});

describe('schedule migrate --to-triggers (dry-run) on the 12-01 HQ crontab (anonymised)', () => {
  const fixture = readFileSync(join(import.meta.dir, '__fixtures__', 'crontab-hq-1201.txt'), 'utf8');
  test('74 cron lines → hq 62 · host 5 · outside 1 · retire 6', () => {
    const report = classifyCrontab(fixture, loadHostSchedulePolicy(REPO));
    expect(report.summary).toEqual({ lines: 74, outside: 1, host: 5, hq: 62, retire: 6, repo: 36, ops: 31 });
    const by = (b: string) => report.rows.filter(r => r.bucket === b).map(r => r.rule).sort();
    expect(by('outside')).toEqual(['trigger-tick']);
    expect(by('host')).toEqual(['guardian-deadman', 'host-ready', 'hq-heartbeat', 'image-bake', 'worktree-hygiene']);
    expect(by('retire')).toEqual(['decommissioned-host', 'demo-window-over', 'demo-window-over', 'demo-window-over', 'demo-window-over', 'latest-refresh']);
    // CRON_TZ=Asia/Seoul above the demo lines carries to every later line
    expect(report.rows.at(-1)).toMatchObject({ line: 121, cron: '0 6 * * 0', timeZone: 'Asia/Seoul', bucket: 'hq', folder: 'ops', fenceRole: 'cron' });
  });

  test('fence unwrap, ids, duplicates and the candidate YAML', () => {
    expect(unwrapFence(`/h/.elanous/bin/hq-fence cron 'cd /h && bash /h/a.sh '"'"'x y'"'"'' >> /tmp/a.log 2>&1 # NOTE`))
      .toEqual({ payload: `cd /h && bash /h/a.sh 'x y' >> /tmp/a.log 2>&1 # NOTE`, fenceRole: 'cron' });
    expect(unwrapFence(`/h/bin/eln hq fence --role cron -- /bin/sh -c 'cd /h && zsh /h/l.sh >> /tmp/l.log 2>&1'`))
      .toEqual({ payload: 'cd /h && zsh /h/l.sh >> /tmp/l.log 2>&1', fenceRole: 'cron' });
    expect(candidateGraphId('cd /h && /bin/zsh /h/seat-state/OP/tools/op-cron-fire.sh 3 >> /tmp/x.log 2>&1', 'r')).toMatch(/^cron-op-cron-fire-3-[0-9a-f]{4}$/);
    expect(candidateGraphId('cd /r && /b/bun bin/elanous.mjs --config-dir /c harness queue tick >> /tmp/q.log', 'r')).toMatch(/^cron-harness-queue-tick-[0-9a-f]{4}$/);
    const policy = loadHostSchedulePolicy(REPO);
    const dup = classifyCrontab('*/5 * * * * /usr/bin/python3 /h/x.py\n*/5 * * * * /usr/bin/python3 /h/x.py\n', policy);
    expect(dup.rows.map(r => `${r.bucket}:${r.rule}`)).toEqual(['hq:default', 'retire:duplicate']);
    const reg = classifyCrontab('*/10 * * * * cd /r && bun bin/elanous.mjs loop cron steward-space --graph g.yaml\n', policy, { registeredIds: new Set(['steward-space']) });
    expect(reg.rows[0]).toMatchObject({ bucket: 'retire', rule: 'registered' });
    const host = classifyCrontab('20 */2 * * * /bin/bash /h/seat-state/RES/tools/wt-hygiene-run.sh\n', policy).rows[0]!;
    const doc = parseYaml(candidateTriggerYaml(host)) as { loop: { scope: string; trigger: { cron: string } }; nodes: Array<{ input?: { command: string } }> };
    expect(doc.loop.scope).toBe('host');
    expect(doc.loop.trigger.cron).toBe('20 */2 * * *');
    expect(doc.nodes[0]!.input!.command).toBe('/bin/bash /h/seat-state/RES/tools/wt-hygiene-run.sh');
  });
});
