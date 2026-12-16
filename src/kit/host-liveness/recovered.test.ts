// HOST-RECOVERED-TRIGGER — unit edges of src/kit/host-liveness/recovered.ts (the end-to-end scene is
// src/ux-sim/sim-world/supervisors/GOAL-HOST-RECOVERED-TRIGGER-PROOF.ts).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  debounceRecovered, downSinceOf, emitRecovered, experimentRow, loadRecoveredPolicy, reactRecovered, recipeArgs, recoveredCandidates, verifyRecovered,
  waitingExperiments, type ReactDeps, type RecoveredEventRow,
} from './recovered.js';
import { validWorldLedgerEvent } from '../../resource-ledger/world-ledger-events.js';
import { readTriggerEventsFrom } from './recovered-graph.js';

const P = loadRecoveredPolicy();
const RECIPE = Object.keys(P.recipes)[0]!;
const NOW = new Date('2026-12-16T10:00:00.000Z');
const ago = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'host-recovered-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const wait = (host: string, experiment: string, recipe = RECIPE, m = 60) => experimentRow({ host, experiment, recipe, op: 'wait', reason: 'test', by: 'GUARDIAN', at: ago(m) });

function deps(o: { stateRoot: string; events: RecoveredEventRow[]; ledger: { event: string }[]; tags: Record<string, string[]>; launchFails?: boolean; notifyFails?: boolean | (() => boolean) }) {
  const launches: string[][] = []; const lines: string[] = []; const recorded: { event: string }[] = [];
  const d: ReactDeps = {
    now: NOW, stateRoot: o.stateRoot, policy: P, triggerEvents: c => ({ rows: o.events.slice(c.offset), end: o.events.length }), ledgerEvents: () => [...o.ledger, ...recorded],
    tagsOf: h => o.tags[h] ?? null, record: rs => { recorded.push(...rs); o.ledger.push(...rs); },
    launch: a => { launches.push([...a]); return o.launchFails ? { ok: false, error: 'boom' } : { ok: true, pid: 1 }; },
    notify: l => { lines.push(l); return typeof o.notifyFails === 'function' ? !o.notifyFails() : !o.notifyFails; },
  };
  return { d, launches, lines, recorded };
}
const ev = (id: string, host: string, down = 42): RecoveredEventRow => ({ id, at: NOW.toISOString(), topic: P.topic, host, down_min: down });

describe('HOST-RECOVERED-TRIGGER', () => {
  test('policy: topic · 30 min debounce · run tag · recipes are eln args', () => {
    expect(P.topic).toBe('host.recovered');
    expect(P.debounceMin).toBe(30);
    expect(P.runTag).toBe('experiment:allowed');
    expect(recipeArgs(P, RECIPE, 'h1')).toEqual(P.recipes[RECIPE]!.args.map(a => a.split('{host}').join('h1')));
    // #46998 r1 m2: the child names the host that came back — two hosts, two different argument lists
    expect(recipeArgs(P, RECIPE, 'h1')).toContain('h1');
    expect(recipeArgs(P, RECIPE, 'h2')).toContain('h2');
    expect(recipeArgs(P, RECIPE, 'h1')).not.toEqual(recipeArgs(P, RECIPE, 'h2'));
    expect(recipeArgs(P, 'nope', 'h1')).toBeNull();
    expect(recipeArgs(P, RECIPE, '../x')).toBeNull();
  });

  test('a policy without the recovered block is refused (fail-closed)', () => {
    const d = tmp(); const p = join(d, 'p.yaml'); writeFileSync(p, 'version: 1\n');
    expect(() => loadRecoveredPolicy(p)).toThrow(/recovered block missing/u);
    const src = readFileSync(join(import.meta.dir, '../../../graphs/policies/host-liveness.yaml'), 'utf8');
    const noHost = join(d, 'nohost.yaml');
    writeFileSync(noHost, src.replace(/args: \[world, sweep, --host, '\{host\}', --by, 'loop:guardian'\]/u, 'args: [land, win-receipt, run, --once]'));
    expect(() => loadRecoveredPolicy(noHost)).toThrow(/must pass the recovered host/u);
  });

  test('candidates = down → ready only · minutes down from the newest acted down cognition row', () => {
    const events = [
      { event: 'world-host-cognition', at: ago(300), host: 'a', changeKey: `host-health:a:down:${ago(300)}`, result: 'acted' },
      { event: 'world-host-cognition', at: ago(90), host: 'a', changeKey: `host-health:a:down:${ago(90)}`, result: 'acted' },
      { event: 'world-host-cognition', at: ago(10), host: 'a', changeKey: `host-health:a:down:${ago(10)}`, result: 'failed' },
    ];
    expect(downSinceOf(events, 'a', 'down')).toBe(ago(90));
    const c = recoveredCandidates([
      { host: 'a', from: 'down', to: 'ready', reason: 'r', evidence: [] },
      { host: 'b', from: 'ready', to: 'down', reason: 'r', evidence: [] },
      { host: 'c', from: 'down', to: 'ready', reason: 'r', evidence: [] },
    ], events, { downHealth: 'down', readyHealth: 'ready' }, NOW);
    expect(c.map(x => [x.host, x.downMin])).toEqual([['a', 90], ['c', null]]);
  });

  test('debounce: within 30 min skipped · after it emitted', () => {
    const c = [{ host: 'a', downSince: null, downMin: 5, recoveredAt: NOW.toISOString() }, { host: 'b', downSince: null, downMin: 5, recoveredAt: NOW.toISOString() }];
    const r = debounceRecovered(c, { a: ago(29), b: ago(31) }, 30, NOW);
    expect(r.emit.map(x => x.host)).toEqual(['b']);
    expect(r.skipped[0]!.why).toContain('debounce 30m');
  });

  test('ledger rows validate · waiting fold: start and cancel consume · failed start and hold keep the wait', () => {
    const w = wait('h', 'e1');
    expect(validWorldLedgerEvent(w as unknown as Record<string, unknown>)).toBe(true);
    expect(validWorldLedgerEvent({ ...w, recipe: 'Bad Recipe' } as unknown as Record<string, unknown>)).toBe(false);
    expect(() => experimentRow({ host: 'h', experiment: '../x', recipe: RECIPE, op: 'wait', reason: 'r', by: 'G' })).toThrow();
    const rows = [w, wait('h', 'e2'), wait('h', 'e3'), wait('other', 'e1'),
      experimentRow({ host: 'h', experiment: 'e1', recipe: RECIPE, op: 'start', ok: true, reason: 'r', by: 'G', at: ago(5) }),
      experimentRow({ host: 'h', experiment: 'e2', recipe: RECIPE, op: 'start', ok: false, reason: 'r', by: 'G', at: ago(5) }),
      experimentRow({ host: 'h', experiment: 'e3', recipe: RECIPE, op: 'hold', reason: 'r', by: 'G', at: ago(4) })];
    expect(waitingExperiments(rows, 'h').map(x => x.experiment)).toEqual(['e2', 'e3']);
    expect(waitingExperiments([...rows, experimentRow({ host: 'h', experiment: 'e3', recipe: RECIPE, op: 'cancel', reason: 'r', by: 'G', at: ago(1) })], 'h').map(x => x.experiment)).toEqual(['e2']);
  });

  test('allowed host: every waiting experiment starts (cap) · one line · consumed once · verify ok', () => {
    const root = tmp();
    const ledger = [1, 2, 3, 4, 5].map(i => wait('lab', `e${i}`, RECIPE, 60 - i));
    const x = deps({ stateRoot: root, events: [ev('1', 'lab')], ledger, tags: { lab: ['experiment:allowed'] } });
    const r = reactRecovered(x.d);
    expect(x.launches).toHaveLength(P.maxExperimentsPerEvent);
    expect(r.reactions[0]!.held.length).toBe(5 - P.maxExperimentsPerEvent);
    expect(x.lines).toEqual([expect.stringContaining(`lab 복귀(꺼짐 42분) · 대기 실험 ${P.maxExperimentsPerEvent}개 시작`)]);
    expect(verifyRecovered(root, NOW.getTime() - 1000)).toMatchObject({ outcome: 'ok' });
    reactRecovered(x.d); // the same event again: consumed, nothing more
    expect(x.launches).toHaveLength(P.maxExperimentsPerEvent);
    expect(x.lines).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(root, 'host-registry', 'recovered', 'cursor.json'), 'utf8')).offset).toBe(1);
  });

  test('#46998 r1 m1: 600 events (past any bounded id memory) → each reacted once · a second run re-reads none', () => {
    const root = tmp();
    const events = Array.from({ length: 600 }, (_, i) => ev(`id-${i}`, `h${i % 7}`));
    const x = deps({ stateRoot: root, events, ledger: [], tags: {} });
    expect(reactRecovered(x.d).reactions).toHaveLength(600);
    expect(reactRecovered(x.d).reactions).toHaveLength(0);
    expect(x.lines).toHaveLength(600);
    events.push(ev('id-600', 'h1'));
    expect(reactRecovered(x.d).reactions.map(r => r.eventId)).toEqual(['id-600']);
  });

  test('#46998 r1 m4: an unposted line goes to the outbox (the experiment is not started again) · the next run posts it · verify follows', () => {
    const root = tmp(); const ledger = [wait('lab', 'e1')];
    let down = true;
    const x = deps({ stateRoot: root, events: [ev('1', 'lab')], ledger, tags: { lab: ['experiment:allowed'] }, notifyFails: () => down });
    expect(reactRecovered(x.d).unposted).toBe(1);
    expect(x.launches).toHaveLength(1);
    expect(verifyRecovered(root, NOW.getTime() - 1000)).toMatchObject({ outcome: 'fail' });
    down = false;
    expect(reactRecovered(x.d).unposted).toBe(0);
    expect(x.launches).toHaveLength(1); // started once
    expect(x.lines.filter(l => l.includes('lab 복귀'))).toHaveLength(2); // the same line, posted on the retry
    expect(verifyRecovered(root, NOW.getTime() - 1000)).toMatchObject({ outcome: 'ok' });
  });

  test('#46998 r1 m3: a failed event append stays pending and the next tick (no transition) emits it once', () => {
    const root = tmp();
    const applied = [{ host: 'lab', from: 'down', to: 'ready', reason: 'r', evidence: [] }];
    const rows: string[] = []; let broken = true;
    const d = { now: NOW, stateRoot: root, policy: P, obs: { downHealth: 'down', readyHealth: 'ready' }, events: [],
      append: (_t: string, f: Record<string, string | number | boolean>) => { if (broken) throw new Error('disk full'); rows.push(String(f.host)); } };
    expect(emitRecovered(applied, d).pending).toEqual(['lab']);
    broken = false;
    expect(emitRecovered([], d).emitted.map(c => c.host)).toEqual(['lab']);
    expect(emitRecovered([], d).emitted).toHaveLength(0);
    expect(rows).toEqual(['lab']);
    expect(emitRecovered(applied, { ...d, now: new Date(NOW.getTime() + 10 * 60_000) }).skipped[0]!.why).toContain('debounce');
  });

  test('no run tag → 0 launches · hold row · wait stays · unregistered host the same', () => {
    const root = tmp();
    const ledger: { event: string }[] = [wait('laptop', 'e1'), wait('ghost', 'e1')];
    const x = deps({ stateRoot: root, events: [ev('1', 'laptop'), ev('2', 'ghost')], ledger, tags: { laptop: ['os:macos'] } });
    reactRecovered(x.d);
    expect(x.launches).toHaveLength(0);
    expect(x.lines.every(l => l.includes('보류 1'))).toBe(true);
    expect(waitingExperiments(ledger, 'laptop')).toHaveLength(1);
  });

  test('nothing waiting → notice only · failed launch keeps the wait and fails verify · unposted line fails verify', () => {
    const root = tmp();
    const a = deps({ stateRoot: root, events: [ev('1', 'idle', -1)], ledger: [], tags: { idle: ['experiment:allowed'] } });
    reactRecovered(a.d);
    expect(a.lines).toEqual(['[host.recovered] idle 복귀(꺼짐 시간 모름) · 대기 실험 0 — 알림만']);
    const root2 = tmp(); const ledger = [wait('lab', 'e1')];
    const b = deps({ stateRoot: root2, events: [ev('9', 'lab')], ledger, tags: { lab: ['experiment:allowed'] }, launchFails: true });
    reactRecovered(b.d);
    expect(waitingExperiments(ledger, 'lab')).toHaveLength(1);
    expect(verifyRecovered(root2, NOW.getTime() - 1000)).toMatchObject({ outcome: 'fail' });
    const root3 = tmp();
    const c = deps({ stateRoot: root3, events: [ev('1', 'idle')], ledger: [], tags: {}, notifyFails: true });
    reactRecovered(c.d);
    expect(verifyRecovered(root3, NOW.getTime() - 1000)).toMatchObject({ outcome: 'fail' });
  });

  test('r1bd: the cursor carries the ledger identity — a replaced ledger of any size is read from its start · a torn tail line waits', () => {
    const d = tmp(); const f = join(d, 'ev.jsonl');
    const line = (id: string) => `${JSON.stringify({ id, at: NOW.toISOString(), topic: P.topic, host: 'h' })}\n`;
    writeFileSync(f, line('a') + line('b'));
    const r1 = readTriggerEventsFrom(f, 0);
    expect(r1.rows.map(r => r.id)).toEqual(['a', 'b']);
    expect(readTriggerEventsFrom(f, r1.end, r1.ledgerId).rows).toHaveLength(0);
    writeFileSync(`${f}.new`, line('c') + line('d') + line('e')); renameSync(`${f}.new`, f); // a new file (rotated in), larger than the old offset
    expect(readTriggerEventsFrom(f, r1.end, r1.ledgerId).rows.map(r => r.id)).toEqual(['c', 'd', 'e']);
    writeFileSync(f, line('x') + '{"id":"y"');
    const t = readTriggerEventsFrom(f, 0);
    expect(t.rows.map(r => r.id)).toEqual(['x']);
  });
});
