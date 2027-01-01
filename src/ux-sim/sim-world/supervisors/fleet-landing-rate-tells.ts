// FLEET-LANDING-RATE-TELLS — Alert owner once when 3h fleet PR landing rate < 30% or 1h assignments < 30, and clear on recovery
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeReport } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type FleetRoadOut = {
  at: string;
  status: string;
  landingRateStatus: string;
  assignmentsStatus: string;
  landingRatePct: number | null;
  landedPrs: number | null;
  totalPrs: number | null;
  assignments1h: number | null;
  topReason: string | null;
  topReasonCount?: number;
  active: boolean;
  notified: boolean;
  cleared: boolean;
  notification?: string | null;
  error?: string;
};

function makeFakeEln(root: string): { bin: string; mailLog: string } {
  const binDir = join(root, 'fake-bin');
  mkdirSync(binDir, { recursive: true });
  const mailLog = join(root, 'owner-mail.jsonl');
  const bin = join(binDir, 'fake-owner-mail');
  writeFileSync(
    bin,
    `#!/usr/bin/env python3
import json, pathlib, sys
log = pathlib.Path(${JSON.stringify(mailLog)})
with log.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({"argv": sys.argv[1:]}) + "\\n")
`,
    'utf-8',
  );
  chmodSync(bin, 0o755);
  return { bin, mailLog };
}

function runFleetRoad(root: string, bin: string, nowIso: string): FleetRoadOut {
  const priorBin = process.env.ELANOUS_BIN;
  process.env.ELANOUS_BIN = bin;
  try {
    const report = nodeReport({
      dir: join(root, 'loop-agents', 'fleet-conductor'),
      now: new Date(nowIso), runId: 'sim-road',
      policy: loadFleetConductorPolicy(undefined, root),
    });
    return report.fleetRoad as FleetRoadOut;
  } finally {
    if (priorBin === undefined) delete process.env.ELANOUS_BIN;
    else process.env.ELANOUS_BIN = priorBin;
  }
}

function readMails(mailLog: string): Array<{ argv: string[] }> {
  if (!existsSync(mailLog)) return [];
  return readFileSync(mailLog, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as { argv: string[] });
}

function writeLedger(root: string, goals: Record<string, unknown>): void {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }), 'utf-8');
}

function isoOffset(baseMs: number, deltaMinutes: number): string {
  return new Date(baseMs + deltaMinutes * 60_000).toISOString();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-LANDING-RATE-TELLS',
    title: 'Alert owner once when 3h fleet PR landing rate < 30% or 1h assignments < 30, and clear on recovery',
    async run(ctx) {
      const root = ctx.universeRoot;
      const { bin, mailLog } = makeFakeEln(root);
      const baseMs = Date.UTC(2026, 11, 25, 6, 0, 0);

      // E2: Unreadable ledger -> must not count as 0, must not notify, records unreadable
      const ledgerDir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(ledgerDir, { recursive: true });
      writeFileSync(join(ledgerDir, 'ledger.json'), '{broken json', 'utf-8');
      const e2 = runFleetRoad(root, bin, isoOffset(baseMs, 0));
      ctx.recorder.event('e2-unreadable', e2);
      if (
        e2.status !== 'unreadable' ||
        e2.landingRateStatus !== 'unreadable' ||
        e2.assignmentsStatus !== 'unreadable' ||
        e2.landingRatePct !== null ||
        e2.assignments1h !== null ||
        e2.notified !== false ||
        readMails(mailLog).length !== 0
      ) {
        return simWorldFailure(JSON.stringify(e2), 'E2 unreadable ledger must not count as 0 or notify');
      }

      // E1: Too few opened PRs (2 PRs, 0 landed, 35 assignments) -> insufficient_sample, no alert
      const e1Goals: Record<string, unknown> = {};
      for (let i = 0; i < 35; i++) {
        e1Goals[`g-e1-${i}`] = {
          id: `g-e1-${i}`,
          at: isoOffset(baseMs, -20),
          status: i < 2 ? 'parked' : 'running',
          ...(i < 2 ? { pr: 100 + i, prAt: isoOffset(baseMs, -40), reason: 'pretsc-red' } : {}),
        };
      }
      writeLedger(root, e1Goals);
      const e1 = runFleetRoad(root, bin, isoOffset(baseMs, 0));
      ctx.recorder.event('e1-insufficient-sample', e1);
      if (
        e1.landingRateStatus !== 'insufficient_sample' ||
        e1.landingRatePct !== null ||
        e1.assignmentsStatus !== 'ok' ||
        e1.active !== false ||
        e1.notified !== false ||
        readMails(mailLog).length !== 0
      ) {
        return simWorldFailure(JSON.stringify(e1), 'E1 too few PRs must record insufficient_sample without alerting');
      }

      // C1: 3h landing rate = 2/10 (20.0% < 30%), 1h assignments = 35 (>= 30) -> notifies once with numbers & top reason
      const c1Goals: Record<string, unknown> = {};
      for (let i = 0; i < 35; i++) {
        const isPr = i < 10;
        const landed = i < 2;
        const reason = i < 8 ? 'pretsc-red' : 'merge-conflict';
        c1Goals[`g-c1-${i}`] = {
          id: `g-c1-${i}`,
          at: isoOffset(baseMs, -15),
          status: landed ? 'landed' : isPr ? 'parked' : 'running',
          ...(isPr ? { pr: 200 + i, prAt: isoOffset(baseMs, -90), ...(landed ? {} : { reason }) } : {}),
        };
      }
      writeLedger(root, c1Goals);
      const c1First = runFleetRoad(root, bin, isoOffset(baseMs, 0));
      const c1Second = runFleetRoad(root, bin, isoOffset(baseMs, 5));
      const mailsAfterC1 = readMails(mailLog);
      ctx.recorder.event('c1-landing-rate-breach', { c1First, c1Second, mailCount: mailsAfterC1.length });
      const c1Body = mailsAfterC1[0]?.argv.at(-1) ?? '';
      if (
        c1First.landingRateStatus !== 'below_threshold' ||
        c1First.landingRatePct !== 20.0 ||
        c1First.assignments1h !== 35 ||
        c1First.topReason !== 'pretsc-red' ||
        c1First.notified !== true ||
        c1Second.notified !== false ||
        mailsAfterC1.length !== 1 ||
        !c1Body.includes('20.0% (2/10)') ||
        !c1Body.includes('35') ||
        !c1Body.includes('pretsc-red')
      ) {
        return simWorldFailure(
          JSON.stringify({ c1First, c1Second, mailsAfterC1 }),
          'C1 must notify owner once with 20.0% (2/10), 35 assignments, and top reason pretsc-red',
        );
      }

      // Recovery after C1 -> clears automatically
      const recover1Goals: Record<string, unknown> = {};
      for (let i = 0; i < 32; i++) {
        const isPr = i < 10;
        const landed = i < 4; // 40.0% >= 30%
        recover1Goals[`g-r1-${i}`] = {
          id: `g-r1-${i}`,
          at: isoOffset(baseMs, -10),
          status: landed ? 'landed' : isPr ? 'parked' : 'running',
          ...(isPr ? { pr: 300 + i, prAt: isoOffset(baseMs, -60) } : {}),
        };
      }
      writeLedger(root, recover1Goals);
      const r1 = runFleetRoad(root, bin, isoOffset(baseMs, 10));
      ctx.recorder.event('c1-recovered', r1);
      if (r1.active !== false || r1.cleared !== true || r1.notified !== false || readMails(mailLog).length !== 1) {
        return simWorldFailure(JSON.stringify(r1), 'C1 recovery must auto-clear alert without extra mail');
      }

      // C2: 1h assignments = 12 (< 30), 3h landing rate = 4/10 (40.0% >= 30%) -> notifies once with numbers & top reason
      const c2Goals: Record<string, unknown> = {};
      for (let i = 0; i < 12; i++) {
        const isPr = i < 10;
        const landed = i < 4;
        c2Goals[`g-c2-${i}`] = {
          id: `g-c2-${i}`,
          at: isoOffset(baseMs, 15),
          status: landed ? 'landed' : isPr ? 'parked' : 'running',
          ...(isPr ? { pr: 400 + i, prAt: isoOffset(baseMs, -30), ...(landed ? {} : { reason: 'no-fleet-room' }) } : {}),
        };
      }
      writeLedger(root, c2Goals);
      const c2First = runFleetRoad(root, bin, isoOffset(baseMs, 20));
      const c2Second = runFleetRoad(root, bin, isoOffset(baseMs, 25));
      const mailsAfterC2 = readMails(mailLog);
      const c2Body = mailsAfterC2[1]?.argv.at(-1) ?? '';
      ctx.recorder.event('c2-assignments-breach', { c2First, c2Second, mailCount: mailsAfterC2.length });
      if (
        c2First.assignmentsStatus !== 'below_threshold' ||
        c2First.assignments1h !== 12 ||
        c2First.landingRatePct !== 40.0 ||
        c2First.topReason !== 'no-fleet-room' ||
        c2First.notified !== true ||
        c2Second.notified !== false ||
        mailsAfterC2.length !== 2 ||
        !c2Body.includes('40.0% (4/10)') ||
        !c2Body.includes('12') ||
        !c2Body.includes('no-fleet-room')
      ) {
        return simWorldFailure(
          JSON.stringify({ c2First, c2Second, mailsAfterC2 }),
          'C2 must notify owner once with 40.0% (4/10), 12 assignments, and top reason no-fleet-room',
        );
      }

      // Recovery after C2 -> clears automatically
      const recover2Goals: Record<string, unknown> = { ...c2Goals };
      for (let i = 12; i < 31; i++) {
        recover2Goals[`g-c2-${i}`] = { id: `g-c2-${i}`, at: isoOffset(baseMs, 28), status: 'running' };
      }
      writeLedger(root, recover2Goals);
      const r2 = runFleetRoad(root, bin, isoOffset(baseMs, 30));
      ctx.recorder.event('c2-recovered', r2);
      if (r2.active !== false || r2.cleared !== true || r2.notified !== false || readMails(mailLog).length !== 2) {
        return simWorldFailure(JSON.stringify(r2), 'C2 recovery must auto-clear alert without extra mail');
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 8, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
