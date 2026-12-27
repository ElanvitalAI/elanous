// 12-23 replay of the phase ledger: the CEO's 50 lands/h stood in the newest rows, an adopted calibration of 13 two days below them, and
// every organ worked to 13. The same hour a calibration with no named bottleneck asked OP to move a knob.
//   SET      the newest decision is the target, also when its number is the standing one
//   ADOPT    adopting a calibration moves its knob and leaves the target alone
//   NO-CAUSE a calibration that cannot name the bottleneck writes its row and sends no card; one that names it still does
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { calibrate } from '../../../kit/op-phase/calibrate.js';
import { liveThroughputTargets } from '../../../kit/stage-slots/live.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { adoptCalibration, appendRow, cosTick, jobFile, liveActive, liveAgentDefs, liveTargetsInForce, phaseLedgerPath, readRows, runDryrunJob, standingTargets, verdictPath } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T05:00:00.000Z');
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHASE-TARGET-IS-WHAT-WAS-SET', title: 'The target in force is the newest one set, and no card asks for a knob without a named bottleneck',
  async run(ctx) {
    const root = ctx.universeRoot;
    setTestStateRoot(root);
    try {
      const until = '2027-02-28T14:59:00.000Z';
      type Target = { landsPerHour: number; greensPerHour: number };
      const oldTargets: Target[] = [{ landsPerHour: 50, greensPerHour: 9 }, { landsPerHour: 13, greensPerHour: 20 }, { landsPerHour: 50, greensPerHour: 20 }];
      const setup = (name: string, count: number, predecessor = false) => {
        const r = join(root, `sealed-${name}`);
        mkdirSync(join(r, 'op-phase'), { recursive: true });
        const rows = oldTargets.slice(0, count).map((targets, i) => ({ v: 1, id: `legacy-${i + 1}`, type: 'desired', at: at(-10 + i), by: 'OP', why: 'legacy decision', phase: 'ACCEL', targets, budgets: {}, until, expiresAt: until, decision: 'approved' }));
        const prior = predecessor ? [{ ...rows[0]!, id: 'prior-decision', at: at(-11), targets: { landsPerHour: 7, greensPerHour: 8 } }] : [];
        writeFileSync(phaseLedgerPath(r), [...prior, ...rows].map(row => JSON.stringify(row)).join('\n') + '\n');
        return r;
      };
      const readTarget = (r: string) => liveTargetsInForce(standingTargets(), r, NOW);
      const calibrateThroughTick = async (r: string) => {
        mkdirSync(join(r, 'loops'), { recursive: true });
        writeFileSync(verdictPath(r), [-3, -2, -1].map(h => JSON.stringify({ at: at(h), verdict: 'measured', lands: 20, greens: 3 })).join('\n') + '\n');
        const cards: string[] = [];
        const deps = { spawnJob: (_key: string) => {}, mail: (m: unknown) => { cards.push(JSON.stringify(m)); return cards.length; }, escalate: () => 'replay' };
        const tick = cosTick(r, new Date(NOW), deps);
        if (!tick.submitted) return { submitted: null, decision: null, stage: null, owner: null, cards: cards.length, collected: 0 };
        const row = await runDryrunJob(r, tick.submitted, new Date(NOW), patch => ({ lands: 13 + Number(patch.evidenceShare ?? 0) * 10, greens: 9 + Number(patch.evidenceShare ?? 0) * 5, util: { judge: 0.8, land: 0.5 }, readyEmpty: 0 }));
        const collected = cosTick(r, new Date(NOW + 60_000), deps);
        return { submitted: true, decision: row.decision, stage: row.bottleneck?.stage, owner: row.bottleneck?.owner, cards: cards.length, collected: collected.collected.length };
      };
      const table: { part: string; event: () => unknown | Promise<unknown>; expect: unknown }[] = [
        { part: 'C1.1', event: () => { const r = setup('current', 3); return { target: readTarget(r), owner: liveActive(r, NOW, { write: false }).active.by }; }, expect: { target: { landsPerHour: 50, greensPerHour: 20 }, owner: 'OP' } },
        { part: 'C1.2', event: () => calibrateThroughTick(setup('blank', 2)), expect: { submitted: true, decision: 'suppressed', stage: '?', owner: 'OP', cards: 0, collected: 1 } },
        { part: 'E1.1', event: () => {
          const r = setup('unchanged', 3); const before = readFileSync(phaseLedgerPath(r), 'utf8');
          appendRow(r, { v: 1, id: 'new-decision', type: 'desired', at: at(-1), by: 'OP', why: 'new decision', phase: 'ACCEL', targets: { landsPerHour: 29, greensPerHour: 16 }, budgets: {}, until, expiresAt: until, decision: 'approved' });
          const beforeRead = readFileSync(phaseLedgerPath(r), 'utf8'); const target = readTarget(r); const after = readFileSync(phaseLedgerPath(r), 'utf8');
          return { target, historical: after.split('\n').slice(0, 3).map(line => JSON.parse(line)), readUnchanged: beforeRead === after };
        }, expect: (() => {
          const r = setup('unchanged-expected', 3); const before = readFileSync(phaseLedgerPath(r), 'utf8');
          return { target: { landsPerHour: 29, greensPerHour: 16 }, historical: before.trimEnd().split('\n').map(line => JSON.parse(line)), readUnchanged: true };
        })() },
        ...oldTargets.map((expected, i) => ({ part: `U1.1 legacy row ${i + 1}`, event: () => {
          const r = setup(`legacy-${i + 1}`, i + 1, true);
          const row = appendRow(r, { v: 1, id: 'automatic', type: 'desired', at: at(-1), by: 'COS', why: 'automatic renewal', phase: 'ACCEL', targets: { landsPerHour: 1, greensPerHour: 1 }, budgets: {}, until, expiresAt: until, decision: 'approved' });
          return { stored: row.targets, target: readTarget(r), owner: liveActive(r, NOW, { write: false }).active.by };
        }, expect: { stored: expected, target: expected, owner: 'COS' } })),
        { part: 'U1.2', event: () => calibrateThroughTick(setup('legacy-blank', 3)), expect: { submitted: true, decision: 'suppressed', stage: '?', owner: 'OP', cards: 0, collected: 1 } },
      ];
      const difference = (expected: unknown, observed: unknown, path = 'outcome'): [string, unknown, unknown] => {
        if (expected && observed && typeof expected === 'object' && typeof observed === 'object') {
          const a = expected as Record<string, unknown>; const b = observed as Record<string, unknown>;
          const key = [...new Set([...Object.keys(a), ...Object.keys(b)])].find(k => !Bun.deepEquals(a[k], b[k]));
          if (key !== undefined) return difference(a[key], b[key], `${path}.${key}`);
        }
        return [path, expected, observed];
      };
      const tableFailures: string[] = [];
      for (const { part, event, expect } of table) {
        const observed = await event();
        if (part === 'C1.2' || part === 'U1.2') {
          const cards = (observed as { cards: number }).cards;
          const label = part === 'C1.2' ? 'C1.2 card count after a calibration with an unnamed stage' : 'U1.2 card count after calibration with three legacy rows';
          if (cards !== 0) tableFailures.push(`${label}: expected 0, observed ${JSON.stringify(cards)}.`);
        }
        if (!Bun.deepEquals(expect, observed)) {
          const [path, expectedValue, observedValue] = difference(expect, observed);
          tableFailures.push(`${part}, the value at the named field: expected ${JSON.stringify({ [path]: expectedValue })}, observed ${JSON.stringify({ [path]: observedValue })}.`);
        }
      }
      const set = (hours: number, by: string, landsPerHour: number, greensPerHour: number) => appendRow(root, { v: 1, id: `desired-${by}-${-hours}`, type: 'desired', at: at(hours), by, why: 'replay', phase: 'ACCEL',
        targets: { landsPerHour, greensPerHour }, budgets: {}, until, expiresAt: until, decision: 'approved' });
      const inForce = () => liveTargetsInForce(standingTargets(), root, NOW);
      const history = () => readRows(root).filter(r => r.type === 'desired').map(r => ({ id: r.id, targets: { ...r.targets } }));
      const checks: string[] = [];
      const check = (label: string, expected: unknown, observed: unknown) => {
        if (!Bun.deepEquals(expected, observed)) checks.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
      };
      set(-52, 'OP', 13, 9);
      check('U1 first legacy row target', { landsPerHour: 13, greensPerHour: 9 }, inForce());
      check('U1 first active row', 'desired-OP-52', liveActive(root, NOW).active.desiredId);
      const first = history();
      set(-37, 'OP', 50, 20);
      check('E1 first historical row after second append', first, history().slice(0, first.length));
      check('U1 second legacy row target', { landsPerHour: 50, greensPerHour: 20 }, inForce());
      check('U1 second active row', 'desired-OP-37', liveActive(root, NOW).active.desiredId);
      const firstTwo = history();
      set(-25, 'COS', 50, 20);
      check('E1 historical rows after third append', firstTwo, history().slice(0, firstTwo.length));
      check('U1 target read after the third legacy row', { landsPerHour: 50, greensPerHour: 20 }, inForce());
      check('U1 third active row', 'desired-COS-25', liveActive(root, NOW).active.desiredId);
      check('U1 third stored target', { id: 'desired-COS-25', targets: { landsPerHour: 50, greensPerHour: 20 } }, history()[2]);
      // The consumer's live entry uses the wall clock and instance state root itself.
      const throughputRoot = join(root, 'throughput-target');
      const farFuture = '2099-01-01T00:00:00.000Z';
      appendRow(throughputRoot, { v: 1, id: 'actual-target', type: 'desired', at: at(-1), by: 'OP', why: 'last set', phase: 'ACCEL',
        targets: { landsPerHour: 31, greensPerHour: 17 }, budgets: {}, until: farFuture, expiresAt: farFuture, decision: 'approved' });
      const oldDir = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE, oldOff = process.env.ELANOUS_PHASE_OFF;
      const oldConfig = getElanousConfigDirOverride(), oldConfigSource = getElanousConfigDirOverrideSource();
      try {
        process.env.ELANOUS_STATE_DIR = throughputRoot; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; delete process.env.ELANOUS_PHASE_OFF;
        setElanousConfigDir(throughputRoot);
        check('C1 actual throughput target in force', { landsPerHour: 31, greensPerHour: 17 }, liveThroughputTargets());
      } finally {
        if (oldConfig) setElanousConfigDir(oldConfig, oldConfigSource); else resetElanousConfigDir();
        for (const [key, value] of [['ELANOUS_STATE_DIR', oldDir], ['ELANOUS_STATE_DIR_SOURCE', oldSource], ['ELANOUS_PHASE_OFF', oldOff]] as const)
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      const originalHistory = history();
      const beforeTargetRead = JSON.parse(JSON.stringify(readRows(root)));
      const beforeTargetBytes = readFileSync(phaseLedgerPath(root), 'utf8');
      const target = inForce();
      check('E1.1 ledger rows after target read', beforeTargetRead, readRows(root));
      check('E1.1 ledger file after target read', beforeTargetBytes, readFileSync(phaseLedgerPath(root), 'utf8'));

      const { policy, active } = liveActive(root, NOW);
      const defs = liveAgentDefs(policy);
      const cards: string[] = [];
      const draft = (key: string, verdict: string) => {
        const out = calibrate({ policy, active, rows: readRows(root), subs: defs.subs, bases: defs.bases, now: new Date(NOW), sources: { verdicts: 'replay', ledger: 'replay' },
          verdicts: [-3, -2, -1].map(h => ({ at: at(h), verdict, lands: 20, greens: 3 })),
          sim: patch => ({ lands: 13 + Number(patch.evidenceShare ?? 0) * 10, greens: 9 + Number(patch.evidenceShare ?? 0) * 5, util: { judge: 0.8, land: 0.5 }, readyEmpty: 0 }) });
        mkdirSync(join(root, 'op-phase', 'jobs'), { recursive: true });
        writeFileSync(jobFile(root, key), JSON.stringify(out));
        for (const state of ['queued', 'done'] as const) appendRow(root, { v: 1, id: `${key}-${state}`, type: 'job', at: at(0), by: 'COS', why: 'replay', kind: 'phase-dryrun', launchKey: key, state });
        const before = cards.length;
        cosTick(root, new Date(NOW), { spawnJob: () => {}, mail: m => { cards.push(JSON.stringify(m)); return cards.length; }, escalate: () => 'replay' });
        return { row: out.row, cards: cards.length - before };
      };
      const blank = draft('blank', 'measured');
      const named = draft('named', 'green-judge');
      const rec = named.row;
      const adopted = adoptCalibration(root, rec.id, 'OP', new Date(NOW + 60_000));

      const got = { target, blank: [blank.row.bottleneck?.stage, blank.row.decision, blank.cards], named: [rec.bottleneck?.stage, rec.decision, named.cards],
        proposed: (rec.targets?.landsPerHour ?? 0) < 50, adopted: adopted.targets, after: inForce(), moved: Object.keys(rec.diff ?? {}).length > 0 };
      const want = { target: { landsPerHour: 50, greensPerHour: 20 }, blank: ['?', 'suppressed', 0], named: ['judge', 'recommended', 1],
        proposed: true, adopted: { landsPerHour: 50, greensPerHour: 20 }, after: { landsPerHour: 50, greensPerHour: 20 }, moved: true };
      check('E1 historical rows after calibration and adoption', originalHistory, history().slice(0, originalHistory.length));

      // Separate ledgers make each legacy decider row observable as the source of
      // the automatic writer's target, even when a value equals standing policy.
      const legacy = [
        { landsPerHour: 13, greensPerHour: 9 },
        { landsPerHour: 50, greensPerHour: 20 },
        { landsPerHour: 31, greensPerHour: 17 },
      ];
      const expected = [
        { landsPerHour: 13, greensPerHour: 9 },
        { landsPerHour: 50, greensPerHour: 20 },
        { landsPerHour: 31, greensPerHour: 17 },
      ];
      for (let i = 0; i < legacy.length; i++) {
        const caseRoot = join(root, `legacy-case-${i + 1}`);
        for (let j = 0; j <= i; j++) {
          appendRow(caseRoot, { v: 1, id: `legacy-${j + 1}`, type: 'desired', at: at(-10 + j), by: 'OP', why: 'legacy decision', phase: 'ACCEL',
            targets: legacy[j]!, budgets: {}, until, expiresAt: until, decision: 'approved' });
        }
        const before = readRows(caseRoot).filter(r => r.type === 'desired').map(r => ({ id: r.id, targets: { ...r.targets } }));
        appendRow(caseRoot, { v: 1, id: 'automatic', type: 'desired', at: at(-1), by: 'COS', why: 'automatic renewal', phase: 'ACCEL',
          targets: { landsPerHour: 1, greensPerHour: 1 }, budgets: {}, until, expiresAt: until, decision: 'approved' });
        const after = readRows(caseRoot).filter(r => r.type === 'desired').map(r => ({ id: r.id, targets: { ...r.targets } }));
        check(`E1 legacy case ${i + 1} historical targets`, before, after.slice(0, before.length));
        check(`U1 legacy row ${i + 1} automatic writer target`, expected[i], after.at(-1)?.targets);
        check(`U1 legacy row ${i + 1} target in force`, expected[i], liveTargetsInForce(standingTargets(), caseRoot, NOW));
        check(`U1 legacy row ${i + 1} real active writer`, 'automatic', liveActive(caseRoot, NOW).active.desiredId);
      }
      ctx.recorder.event('phase-target', got);
      if (tableFailures.length || checks.length) {
        // SimKit summarizes only the first LF-delimited diff; U+2028 retains each visible failure line.
        const failures = [...tableFailures, ...checks].join('\u2028');
        return { ok: false, reason: failures, diff: failures };
      }
      if (Bun.deepEquals(got, want)) return { ok: true };
      const key = (Object.keys(want) as (keyof typeof want)[]).find(k => !Bun.deepEquals(got[k], want[k]))!;
      const failure = `whole result: expected ${JSON.stringify({ [key]: want[key] })}, observed ${JSON.stringify({ [key]: got[key] })}.`;
      return { ok: false, reason: failure, diff: failure };
    } finally { setTestStateRoot(null); }
  },
}];
