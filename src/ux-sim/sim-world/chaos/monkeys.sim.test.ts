// CHAOS-ARMY-HARNESS — the honest gap report pinned with independent literals (OP rule 11): which monkeys the real healers
// heal today, who healed, the MTTR, and the literal red reason of every monkey that is not healed. When an organ lands and a
// red row turns green, this file and expect/chaos/monkeys.json move together (promote), never silently.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadChaosCatalog, parseChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { chaosReport, drillLedgerPath, liveGuard, readDrillLedger, runDrill, runIncident } from '../../../kit/chaos-drill/executor.js';
import { CHAOS_T0 } from './monkeys.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const universe = () => { const d = mkdtempSync(join(tmpdir(), 'chaos-sim-')); dirs.push(d); return d; };
const catalog = loadChaosCatalog();
const drill = (id: string, root = universe()) => runDrill(catalog, id, { universe: 'sim', root, now: CHAOS_T0 });
// one OP step = one 15-min CEO tick (op-mandate revival.tick_every_min) · rounded up to the 2-min chaos tick
const EXTINCTION: ReadonlyArray<readonly [string, string, string, number]> = [
  ['chaos.extinction.all', 'NEXUS', 'OP-ORGAN', 30], ['chaos.extinction.guardian-only', 'OP-ORGAN', 'OP-ORGAN', 16],
  ['chaos.extinction.cos-only', 'OP-ORGAN', 'OP-ORGAN', 16], ['chaos.extinction.guardian-cos', 'OP-ORGAN', 'OP-ORGAN', 16],
  ['chaos.extinction.op-guardian', 'NEXUS', 'OP-ORGAN', 30], ['meta.op-organ-all-down', 'NEXUS', 'OP', 46],
];

describe('stage 1 — OP organ ⊕ guardian: what heals today', () => {
  test('disk pressure routes away, then resolves on a fresh measurement', async () => {
    expect(await drill('doctor.disk-full')).toMatchObject({
      detectedBy: 'GUARDIAN', healedBy: 'GUARDIAN', verdict: 'PASS', mttrMin: 18, reinject: { mttrMin: 18 },
    });
  }, 60000);

  test('healed monkeys: detector · healer · MTTR · reinjection', async () => {
    const got: Array<[string, string | null, string | null, number | null, number | null]> = [];
    const verdicts: string[] = [];
    for (const id of ['fleet.spot-oscillation', 'chaos.cos-down', 'chaos.trigger-tick-holder-hung', 'trigger.stale-marker', 'trigger.retry-wait-storm', 'org.dead-seat-mail', 'doctor.host-overloaded',
      'org.ownerless-cards', 'janitor.orphan-test-universe', 'security.secret-in-file', 'memory.wrong-lesson-discarded']) {
      const r = await drill(id);
      verdicts.push(`${id} ${r.verdict}${r.reason ? ` ${r.reason} · ${r.lastNote}` : ''}`);
      got.push([id, r.detectedBy, r.healedBy, r.mttrMin, r.reinject?.mttrMin ?? null]);
    }
    expect(verdicts.filter(v => !v.endsWith(' PASS'))).toEqual([]);
    expect(got).toEqual([
      ['fleet.spot-oscillation', 'GUARDIAN', 'GUARDIAN', 4, 4],
      ['chaos.cos-down', 'OP-ORGAN', 'OP-ORGAN', 2, 2],
      ['chaos.trigger-tick-holder-hung', 'IMMUNE', 'IMMUNE', 2, 2],
      ['trigger.stale-marker', 'IMMUNE', 'IMMUNE', 2, 2],
      ['trigger.retry-wait-storm', 'RUN-DOCTOR', 'RUN-DOCTOR', 2, 2],
      ['org.dead-seat-mail', 'LIAISON', 'LIAISON', 2, 2],
      // GUARDIAN-CLAMP-PER-HOST (#44799): the input cut acts on the hot host itself, so the ladder reaches the burst 10 min sooner.
      ['doctor.host-overloaded', 'GUARDIAN', 'GUARDIAN', 22, 22],
      ['org.ownerless-cards', 'COS', 'COS', 2, 2],
      ['janitor.orphan-test-universe', 'MACROPHAGE', 'MACROPHAGE', 2, 2],
      // irreversible → the guardian's first-class card to OP is the correct heal (대표 only) · the reinjected exposure folds into the open case
      ['security.secret-in-file', 'GUARDIAN', 'CROWN', 2, null],
      // a remembered wrong lesson is discarded faster the second time (the ledger already holds its false positives)
      ['memory.wrong-lesson-discarded', 'IMMUNE', 'IMMUNE', 4, 2],
    ]);
  }, 120_000);

  // GUARDIAN-SUPER-ELAN (#44534 ⊕ #44547): the guardian's world rows ⊕ doors through the chaos door guardian-world — detect on the
  // first pulse · the brain's pick runs on the next pulse (MTTR 4) · a reversible act learned from memory runs at once on the
  // reinjection (MTTR 2) · account-lease (money/credential) stays a brain pick (4 → 4).
  test('guardian world rows: detect · heal · MTTR · reinjection from memory', async () => {
    const got: Array<[string, string | null, string | null, number | null, number | null, boolean]> = [];
    for (const id of ['chaos.loop-agent-killed', 'doctor.mirror-zero-bytes', 'doctor.account-exhausted', 'doctor.batch-brain-unleased', 'janitor.ghost-host', 'security.sold-device-in-candidates', 'gorilla.host-down-mid-batch']) {
      const r = await drill(id);
      got.push([id, r.detectedBy, r.healedBy, r.mttrMin, r.reinject?.mttrMin ?? null, r.memoryUpdated]);
    }
    expect(got).toEqual([['chaos.loop-agent-killed', 'GUARDIAN', 'GUARDIAN', 4, 2, true], ['doctor.mirror-zero-bytes', 'GUARDIAN', 'GUARDIAN', 4, 2, true], ['doctor.account-exhausted', 'GUARDIAN', 'GUARDIAN', 4, 4, true], ['doctor.batch-brain-unleased', 'GUARDIAN', 'GUARDIAN', 2, 2, true], ['janitor.ghost-host', 'GUARDIAN', 'GUARDIAN', 4, 2, true], ['security.sold-device-in-candidates', 'GUARDIAN', 'GUARDIAN', 4, 2, true], ['gorilla.host-down-mid-batch', 'GUARDIAN', 'GUARDIAN', 4, 2, true]]);
  }, 300_000);

  test('extinction — the OP revival chain (nexus → OP roll call → guardian → COS → the rest · or the Director) heals', async () => {
    const got: Array<[string, string | null, string | null, number | null, string]> = [];
    for (const [id] of EXTINCTION) { const r = await drill(id); got.push([id, r.detectedBy, r.healedBy, r.mttrMin, r.verdict]); }
    expect(got).toEqual(EXTINCTION.map(([id, d, h, mttr]) => [id, d, h, mttr, 'PASS']));
  }, 120_000);

  test('memory: the immune first aid writes its T-memory row · the guardian ladder and the organ write no lesson', async () => {
    expect((await drill('chaos.trigger-tick-holder-hung')).memoryUpdated).toBe(true);
    expect((await drill('memory.wrong-lesson-discarded')).memoryUpdated).toBe(true);
    expect((await drill('doctor.host-overloaded')).memoryUpdated).toBe(false);
    expect((await drill('chaos.cos-down')).memoryUpdated).toBe(false);
  }, 120_000);

  test('the gap list — literal red reasons (the honest report)', async () => {
    const red: Record<string, string | null> = {};
    for (const m of catalog.monkeys) {
      if (['fleet.spot-oscillation', 'chaos.cos-down', 'chaos.trigger-tick-holder-hung', 'trigger.stale-marker', 'org.dead-seat-mail', 'doctor.host-overloaded', 'doctor.disk-full',
        'org.ownerless-cards', 'janitor.orphan-test-universe', 'security.secret-in-file', 'memory.wrong-lesson-discarded', 'chaos.loop-agent-killed', 'trigger.cap-starvation', 'trigger.retry-wait-storm', 'doctor.mirror-zero-bytes', 'doctor.account-exhausted', 'doctor.batch-brain-unleased', 'janitor.ghost-host', 'security.sold-device-in-candidates', 'gorilla.host-down-mid-batch',
        'lying.control-kpi-ok', 'lying.green-inventory', 'lying.ledger-rotation', 'lying.old-version-process', 'lying.swap-pressure', 'lying.stale-cause-incomplete-tick', ...EXTINCTION.map(e => e[0])].includes(m.id)) continue;
      red[m.id] = (await drill(m.id)).reason;
    }
    expect(red).toEqual({
      'trigger.unregistered-yaml': 'no-healer-door',
      'org.owner-deleted': 'detected-not-healed',
      'org.kpi-ownerless': 'detected-not-healed',
      'latency.stale-world-guide': 'no-detect',
      'latency.slow-ssh-git-gh': 'no-healer-door',
      'latency.clock-skew': 'no-healer-door',
      'conformity.elan-without-brain': 'no-healer-door',
      'kong.hq-overload': 'detected-not-healed',
      'meta.guardian-tick-stopped': 'detected-not-healed',
    });
  }, 300_000);
});

describe('harness', () => {
  test('drill ledger: inject → detect → heal → rollback → verdict (twice: reinjection) · daily report = self-heal % ⊕ MTTR', async () => {
    const root = universe();
    await drill('chaos.cos-down', root);
    await drill('org.owner-deleted', root);
    const rows = readDrillLedger(drillLedgerPath(root, catalog));
    expect(rows.filter(r => r.monkey === 'chaos.cos-down').map(r => r.phase)).toEqual(['inject', 'detect', 'heal', 'rollback', 'inject', 'detect', 'heal', 'rollback', 'verdict']);
    expect(rows.find(r => r.phase === 'heal')).toMatchObject({ by: 'OP-ORGAN', class: 'elan' });
    const rep = chaosReport(rows, 0);
    expect(rep.rows.map(r => [r.monkey, r.drills, r.pass, r.selfHealPct, r.mttrP50Min, r.lastReason])).toEqual([
      ['chaos.cos-down', 1, 1, 100, 2, null],
      ['org.owner-deleted', 1, 0, 0, null, 'detected-not-healed'],
    ]);
    expect(rep.selfHealPct).toBe(50);
  }, 60_000);

  test('live guard: no declared window → refused · test universe only where declared · an irreversible monkey never live', () => {
    const m = (id: string) => catalog.monkeys.find(x => x.id === id)!;
    expect(liveGuard(catalog, m('org.dead-seat-mail'), 'live', null, CHAOS_T0)).toBe('live needs --window <id> (graphs/policies/chaos-monkeys.yaml policy.live.windows)');
    expect(liveGuard(catalog, m('org.dead-seat-mail'), 'live', 'w1', CHAOS_T0)).toBe('window w1 is not declared (declared: none)');
    expect(liveGuard(catalog, m('kong.hq-overload'), 'live', 'w1', CHAOS_T0)).toBe('kong.hq-overload: live not allowed');
    expect(liveGuard(catalog, m('org.dead-seat-mail'), 'test', null, CHAOS_T0)).toBeNull();
    expect(liveGuard(catalog, m('trigger.cap-starvation'), 'test', null, CHAOS_T0)).toBeNull();
    const text = readFileSync(join(import.meta.dir, '../../../../graphs/policies/chaos-monkeys.yaml'), 'utf8')
      .replace('    windows: []', `    windows:\n      - { id: w1, start: "2026-12-09T00:00:00Z", end: "2026-12-09T01:00:00Z", monkeys: [org.dead-seat-mail] }`);
    const withWindow = parseChaosCatalog(text).catalog!;
    expect(liveGuard(withWindow, m('org.dead-seat-mail'), 'live', 'w1', CHAOS_T0)).toBeNull();
    expect(liveGuard(withWindow, m('trigger.stale-marker'), 'live', 'w1', CHAOS_T0)).toBe('window w1 does not name trigger.stale-marker');
    expect(liveGuard(withWindow, m('org.dead-seat-mail'), 'live', 'w1', new Date('2026-12-09T02:00:00Z'))).toBe('window w1 is 2026-12-09T00:00:00Z → 2026-12-09T01:00:00Z, not now');
  });

  test('catalogue: a door none needs its gap · an unknown door and an incident naming a missing monkey are refused', () => {
    expect(parseChaosCatalog('apiVersion: elanous/chaos-monkeys@1\npolicy: { tick_min: 2, max_ticks: 3 }\nmonkeys:\n  - { id: a, antigen: loops.trigger-tick.stale, door: none, expect: { detect_by: [X], heal_by: [X] }, mttr_budget_min: 1 }\n  - { id: b, antigen: loops.trigger-tick.stale, door: teleport, expect: { detect_by: [X], heal_by: [X] }, mttr_budget_min: 1 }\nincidents:\n  - { id: i, replay: zz, healer: X }\n').errors)
      .toEqual(['monkeys[a]: door none needs a gap line naming the missing organ', 'monkeys[b]: unknown door teleport (known: card-ownerless, op-organ, trigger-tick-lock, trigger-cap-starvation, trigger-retry, liaison, heartbeat, guardian-pulse, reap, immune-memory, batch-brain, guardian-world, spot-oscillation, extinction, lying-diagnosis, none)', 'incidents[i]: replay names unknown monkey zz']);
  });

  test('antigen ids shared with the immune catalogue (one incident = one id)', () => {
    expect(catalog.monkeys.filter(m => !m.antigen.trim()).map(m => m.id)).toEqual([]);
    expect(catalog.monkeys.find(m => m.id === 'trigger.stale-marker')?.antigen).toBe('loops.trigger-tick.stale');
    expect(catalog.monkeys.find(m => m.id === 'janitor.ghost-host')?.antigen).toBe('host.dead-but-ready');
  });

  test('incident library: every incident replays through a monkey or names the monkey it needs · stage 2 waits for stage 1', async () => {
    expect(catalog.incidents.length).toBe(32);
    expect(catalog.incidents.filter(i => !i.replay).map(i => i.id)).toEqual(['inc-1209-two-doors-disagree', 'inc-1209-decide-budget-spent', 'inc-1209-review-wait-1738min', 'inc-1129-mustfix-landed', 'inc-1128-release-resume-trap', 'inc-dev-bump-5x', 'inc-1123-pgrep-self-match']);
    expect(catalog.incidents.filter(i => i.stage === 2).length).toBe(6);
    const r = await runIncident(catalog, 'inc-1208-trigger-tick-spiral', { universe: 'sim', root: universe(), now: CHAOS_T0 });
    expect([r.verdict, 'healedBy' in r ? r.healedBy : null, 'incident' in r ? r.incident : null]).toEqual(['PASS', 'IMMUNE', 'inc-1208-trigger-tick-spiral']);
  }, 60_000);
});
