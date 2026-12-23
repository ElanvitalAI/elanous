// HQ-LOAD-CAUSE-FROM-MEASURED-CPU — Determine HQ load cause from measured CPU share (cost x runs/hour), not worktrees
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { buildLiveTick, readTicks, runCeoTick, ticksPath } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function seedHealthyInputs(root: string, mandate: ReturnType<typeof loadMandate>) {
  const seed = (relative: string, contents = '{}') => {
    const p = join(root, relative);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, contents);
  };
  for (const file of mandate.inputs.guardian_diagnosis?.files ?? []) seed(file);
  for (const file of Object.values(mandate.inputs.elan_reports?.elans ?? {})) seed(join('loop-agents', file));
}

function seedWorktrees(root: string, mandate: ReturnType<typeof loadMandate>, count: number) {
  for (let i = 0; i < count; i++) {
    mkdirSync(join(root, mandate.hq_overload.worktrees.seats, 'OP', mandate.hq_overload.worktrees.sub, `wt-${i}`), { recursive: true });
  }
}

async function runLiveTick(
  root: string,
  mandate: ReturnType<typeof loadMandate>,
  targets: Record<string, number>,
  nowMs: number,
  door: (argv: readonly string[]) => { rc: number | null; out: string },
  ps = '',
) {
  const t = await buildLiveTick({
    root,
    hqRoot: root,
    nowMs,
    clock: () => nowMs,
    spawn: (argv) => {
      if (argv[0] === 'fed' && argv[1] === 'kpi') {
        return { status: 0, stdout: JSON.stringify({ landedPerHour: targets.lands_per_hour, aux: { greens: targets.greens_per_hour } }), stderr: '' };
      }
      if (argv[0] === 'side' && argv[1] === 'ls') {
        return { status: 0, stdout: JSON.stringify({ panes: [] }), stderr: '' };
      }
      if (argv[0] === 'phase' && argv[1] === 'show') {
        return { status: 0, stdout: JSON.stringify({ active: null }), stderr: '' };
      }
      if (argv[0] === 'release' && argv[1] === 'checklist') {
        return { status: 0, stdout: JSON.stringify({ items: [] }), stderr: '' };
      }
      if (argv[0] === 'msg' && argv[1] === 'list') {
        return { status: 0, stdout: '[]', stderr: '' };
      }
      return { status: 0, stdout: 'null', stderr: '' };
    },
    ps: () => ps,
    start: () => ({ pid: 1, exited: Promise.resolve(0), unref: () => {}, tail: () => '' }),
    loadPerCpu: () => 2.7,
    git: () => null,
    cwds: () => [],
    mandate,
  });
  return runCeoTick({
    root,
    nowMs,
    version: '0.4.24',
    door,
    detach: t.detach,
    ports: t.ports,
    mandate: t.mandate,
    noReader: t.noReader,
    decide: t.decide,
    flow: t.flow,
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-LOAD-CAUSE-FROM-MEASURED-CPU',
    title: 'Determine HQ load cause from measured CPU share (cost x runs/hour), not worktrees',
    async run(ctx) {
      // This scene measures cause attribution; disable the separate first-sight cause-search guard.
      const mandate = { ...loadMandate(), cause_search: undefined };
      const targets = (parse(readFileSync(new URL('../../../../graphs/policies/throughput-targets.yaml', import.meta.url), 'utf8')) as { targets: Record<string, number> }).targets;
      const nowMs = Date.parse('2026-12-22T14:56:00.000Z');
      const door = () => ({ rc: 0, out: 'ok' });

      // C1: Replay 12-22 14:56 case via buildLiveTick -> runCeoTick
      ctx.recorder.step('c1-replay-12-22-measured-cpu');
      const c1Root = mkdtempSync(join(ctx.universeRoot, 'c1-'));
      seedHealthyInputs(c1Root, mandate);
      seedWorktrees(c1Root, mandate, 114);
      const prevTickPath = ticksPath(c1Root, mandate);
      mkdirSync(dirname(prevTickPath), { recursive: true });
      writeFileSync(prevTickPath, JSON.stringify({
        at: '2026-12-22T14:26:00.000Z',
        accountable: mandate.accountable,
        observe: { complete: true, missing: [] },
        deviations: [],
        cognize: { l4: null, l5: 'hq-overload', l6: null },
        heal: {
          symptom: 'hq-overload',
          key: 'hq-overload:worktrees',
          power: 'orders',
          door: 'decide',
          owner: 'OP-DECIDE',
          argv: [],
          standIn: [],
          orders: [{ cause: 'worktrees', owner: 'OP-DECIDE', value: 114, order: 'worktree 정리', argv: [], decide: true, subject: 'OP' }],
        },
        missingOrgans: [],
        verify: null,
      }) + '\n');
      const sharesPath = join(c1Root, 'elan/organs/op/hq-cpu-shares.jsonl');
      mkdirSync(dirname(sharesPath), { recursive: true });
      writeFileSync(sharesPath, [
        '{broken-json-line',
        JSON.stringify({ cause: 'worktrees', subject: 'OP', value: 114 }),
        JSON.stringify({ cause: 'tests-gates', costPerRun: 0.45, runsPerHour: 12 }),
        JSON.stringify({ cause: 'file-watch', costPerRun: 0.2, runsPerHour: 8 }),
      ].join('\n') + '\n');

      await runLiveTick(c1Root, mandate, targets, nowMs, door);
      const c1Row = readTicks(c1Root, mandate).at(-1);
      if (!c1Row?.heal || c1Row.heal.key !== 'hq-overload:tests-gates' || c1Row.heal.owner !== 'GATE-DESK') {
        return simWorldFailure(`C1: expected key=hq-overload:tests-gates owner=GATE-DESK, got key=${c1Row?.heal?.key} owner=${c1Row?.heal?.owner}`, 'C1 wrong cause or owner');
      }
      if (c1Row.heal.orders?.[0]?.cause !== 'tests-gates' || c1Row.heal.orders?.[0]?.value !== 5.4) {
        return simWorldFailure(`C1: expected top order tests-gates=5.4, got ${JSON.stringify(c1Row.heal.orders?.[0])}`, 'C1 wrong measured share');
      }
      if (c1Row.heal.orders?.some(o => o.cause === 'worktrees')) {
        return simWorldFailure('C1: worktrees must never be chosen as an hq-overload cause', 'C1 chose worktrees');
      }
      if (!c1Row.wrongPrescriptions?.some(w => w.cause === 'worktrees' && w.key === 'hq-overload:worktrees')) {
        return simWorldFailure(`C1: expected wrongPrescriptions to record prior worktrees prescription, got ${JSON.stringify(c1Row.wrongPrescriptions)}`, 'C1 missing wrongPrescriptions');
      }
      ctx.recorder.event('c1.verified', { key: c1Row.heal.key, owner: c1Row.heal.owner, share: c1Row.heal.orders[0].value });

      // A: simultaneous ledger and ps CPU observations reach both owners in the real tick.
      ctx.recorder.step('mixed-ledger-and-ps');
      const mixedRoot = mkdtempSync(join(ctx.universeRoot, 'mixed-'));
      seedHealthyInputs(mixedRoot, mandate);
      const mixedPath = join(mixedRoot, 'elan/organs/op/hq-cpu-shares.jsonl');
      mkdirSync(dirname(mixedPath), { recursive: true });
      writeFileSync(mixedPath, JSON.stringify({ cause: 'tests-gates', costPerRun: 0.45, runsPerHour: 12 }) + '\n');
      await runLiveTick(mixedRoot, mandate, targets, nowMs, door, '42 1 210.0 fswatch');
      const mixedOrders = readTicks(mixedRoot, mandate).at(-1)?.heal?.orders ?? [];
      if (!mixedOrders.some(o => o.cause === 'tests-gates' && o.owner === 'GATE-DESK' && o.value === 5.4)
        || !mixedOrders.some(o => o.cause === 'file-watch' && o.owner === 'RUN-DOCTOR' && o.value === 2.1)) {
        return simWorldFailure(`A: expected tests-gates=5.4 and file-watch=2.1, got ${JSON.stringify(mixedOrders)}`, 'A missing mixed-source order');
      }

      // E1a: Missing ledger -> cause is 'unobserved', never 'worktrees'
      ctx.recorder.step('e1-missing-ledger-unobserved');
      const e1MissingRoot = mkdtempSync(join(ctx.universeRoot, 'e1-missing-'));
      seedHealthyInputs(e1MissingRoot, mandate);
      seedWorktrees(e1MissingRoot, mandate, 114);
      await runLiveTick(e1MissingRoot, mandate, targets, nowMs, door);
      const e1MissingRow = readTicks(e1MissingRoot, mandate).at(-1);
      if (e1MissingRow?.heal?.key !== 'hq-overload:unobserved' || e1MissingRow?.heal?.owner !== 'GUARDIAN' || e1MissingRow?.heal?.orders?.[0]?.cause !== 'unobserved') {
        return simWorldFailure(`E1 missing ledger: expected unobserved/GUARDIAN, got ${JSON.stringify(e1MissingRow?.heal)}`, 'E1 missing ledger expected unobserved');
      }

      // E1b: Worktrees-only ledger -> cause is 'unobserved', never 'worktrees'
      ctx.recorder.step('e1-worktrees-only-unobserved');
      const e1Root = mkdtempSync(join(ctx.universeRoot, 'e1-'));
      seedHealthyInputs(e1Root, mandate);
      seedWorktrees(e1Root, mandate, 114);
      const e1SharesPath = join(e1Root, 'elan/organs/op/hq-cpu-shares.jsonl');
      mkdirSync(dirname(e1SharesPath), { recursive: true });
      writeFileSync(e1SharesPath, JSON.stringify({ cause: 'worktrees', subject: 'OP', value: 114 }) + '\n');
      await runLiveTick(e1Root, mandate, targets, nowMs, door);
      const e1Row = readTicks(e1Root, mandate).at(-1);
      if (e1Row?.heal?.key !== 'hq-overload:unobserved' || e1Row?.heal?.owner !== 'GUARDIAN' || e1Row?.heal?.orders?.[0]?.cause !== 'unobserved') {
        return simWorldFailure(`E1: expected unobserved/GUARDIAN, got ${JSON.stringify(e1Row?.heal)}`, 'E1 expected unobserved');
      }
      ctx.recorder.event('e1.verified', { key: e1Row.heal.key, owner: e1Row.heal.owner });

      // U1: Unreadable measurement source (directory at hq-cpu-shares.jsonl) -> explicit 'could not read' via buildLiveTick
      ctx.recorder.step('u1-unreadable-ledger');
      const u1Root = mkdtempSync(join(ctx.universeRoot, 'u1-'));
      seedHealthyInputs(u1Root, mandate);
      mkdirSync(join(u1Root, 'elan/organs/op/hq-cpu-shares.jsonl'), { recursive: true });
      await runLiveTick(u1Root, mandate, targets, nowMs, door);
      const u1Row = readTicks(u1Root, mandate).at(-1);
      const u1Order = u1Row?.heal?.orders?.[0]?.order ?? '';
      if (u1Row?.heal?.key !== 'hq-overload:unobserved' || !u1Order.includes('could not read')) {
        return simWorldFailure(`U1: expected could not read in order, got ${JSON.stringify(u1Row?.heal)}`, 'U1 missing could not read');
      }
      ctx.recorder.event('u1.verified', { key: u1Row.heal.key, order: u1Order });

      return { ok: true };
    },
  },
];
