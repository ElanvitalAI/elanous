// AUD-FALSE-GREEN-WORLD-CROSSCHECK — Supervisor audit reassesses kpiState via liaison-map primary_kpi and puts unknown first in summary.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, liveFleetAuditDeps, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, judgeFleet, summaryLines, type FleetMember, type FleetReading } from '../../../kit/fleet-audit/index.js';
import { checkoutFleetPolicy } from '../../elan-sim/worlds/fleet-audit.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { SITUATION_FILE } from '../../../kit/liaison/index.js';
import { situationDir } from '../../../kit/liaison/live.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import { seedAgent } from '../supervisors/fleet-audit.js';
import { type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const AUDITOR = 'supervisor-auditor';
const T0 = Date.parse('2026-12-12T00:00:00Z');
const MIN = 60_000;
const at = (min: number) => new Date(T0 + min * MIN);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function writeSituation(stateRoot: string, now: Date, landsPerH: number): void {
  const dir = situationDir(stateRoot);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, SITUATION_FILE), JSON.stringify({
    at: now.toISOString(),
    landsPerH,
    targets: { lands_per_hour: 50 },
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'AUD-FALSE-GREEN-WORLD-CROSSCHECK',
    title: 'Supervisor audit reassesses kpiState via liaison-map primary_kpi and puts unknown first in summary',
    async run(ctx) {
      // Preserve the standalone unread-KPI summary check alongside the live audit path.
      const unknownAt = new Date('2026-12-12T05:00:00Z');
      const unknownReading: FleetReading = { id: 'train-manager', l0: 'OP', trigger: null, cadenceMin: 15, level: 'live', tickAt: '2026-12-12T04:55:00Z', tickError: null, kpiState: 'unknown', kpi: null, breachSince: null, acted: 0, failed: 0, refused: 0, topRefusal: null, escalated: false, lessons: 0 };
      const summaryPolicy = checkoutFleetPolicy(process.cwd());
      const summary = summaryLines(judgeFleet([unknownReading], summaryPolicy, unknownAt), {}, { hour: unknownAt.toISOString(), red: false, redSinceMin: null, ledger: 'synthetic', actsLastHour: 'none' }, summaryPolicy);
      ctx.recorder.event('audit-summary', { first: summary[0] });
      if (!summary[0]?.startsWith('Unknown: 1 agent(s) with unmeasured facts · ')) return fail('expected-unknown-kpi-summary', summary[0]);
      const stateRoot = ctx.universeRoot;
      const card = readGraphBody(`${AUDITOR}-agent`).card;
      const mails: Array<{ key: string; to: string; body: string; kind: string }> = [];
      const sent = new Set<string>();
      const post = (key: string, to: string, body: string, kind = 'info') => {
        if (sent.has(key)) return null;
        sent.add(key);
        mails.push({ key, to, body, kind });
        return mails.length;
      };
      const members: FleetMember[] = [{ id: 'train-manager', l0: 'TC', trigger: 'train-manager-agent', cadenceMin: 15 }];
      const live = liveFleetAuditDeps({ stateRoot, card } as Parameters<typeof liveFleetAuditDeps>[0]);
      const deps: FleetAuditDeps = {
        members: () => members,
        reading: (m, now, windowMin) => readFleetReading(stateRoot, m, now, windowMin),
        refire: () => ({ ok: true, line: 'queued' }),
        post: (k, to, b, kind) => post(k, to, b, kind),
        bus: () => 'posted',
        notify: () => true,
        acctPolicy: () => readAcctPolicy(),
        accountability: live.accountability!,
        worldPrimaryKpi: live.worldPrimaryKpi!,
      };
      const body = createFleetAuditBody({ stateRoot, card }, deps);
      const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, AUDITOR, card.supervisor), post: (k, to, b) => post(k, to, b), beat: () => {} };
      const tick = (min: number) => tickAgent(card, body, ports, at(min), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });

      // 1. Seed train-manager with card-control KPI ok, 0 acts, but world dashboard landsPerH = 0 (< 50)
      seedAgent(stateRoot, { id: 'train-manager', l0: 'TC', tickAgoMin: 5, kpiOk: true }, at(0).getTime());
      writeSituation(stateRoot, at(0), 0);
      await tick(0);

      // 2. Advance 6 hours (360 min): card still claims kpiOk: true, dashboard still shows landsPerH: 0
      seedAgent(stateRoot, { id: 'train-manager', l0: 'TC', tickAgoMin: 5, kpiOk: true }, at(360).getTime());
      writeSituation(stateRoot, at(360), 0);
      await tick(360);

      const ledger = readFileSync(join(agentHome(stateRoot, AUDITOR), 'audit', 'latest.md'), 'utf8');
      const tmRow = ledger.split('\n').find(l => l.startsWith('| train-manager ')) ?? '';
      ctx.recorder.event('audit-breach-row', { row: tmRow });
      if (!tmRow.includes('위반 6h')) return fail('expected-reassessed-breach-6h', { tmRow });
      if (!tmRow.includes('아픔')) return fail('expected-sick', { tmRow });
      if (!tmRow.includes('거짓 초록')) return fail('expected-false-green', { tmRow });
      if (!tmRow.includes('보기만 함')) return fail('expected-watch-only', { tmRow });

      const summaryMail = mails.find(m => m.key.startsWith('fleet-audit:summary:2026-12-12T06'));
      if (!summaryMail) return fail('expected-summary-mail', { keys: mails.map(m => m.key) });
      const firstLine = summaryMail.body.split('\n')[0] ?? '';
      ctx.recorder.event('audit-summary-first-line', { firstLine });
      if (!/감독 감사 06시 UTC · 모름 \d+ · 루프 에이전트 1 · /u.test(firstLine)) {
        return fail('expected-unknown-first-in-summary', { firstLine });
      }

      // 3. Edge E1: primary KPI meets target (landsPerH = 60 >= 50), control KPI ok, 5 acts → normal (no false-green / no sick)
      seedAgent(stateRoot, {
        id: 'train-manager',
        l0: 'TC',
        tickAgoMin: 5,
        kpiOk: true,
        journal: Array.from({ length: 5 }, (_, i) => ({ status: 'acted' as const, what: `landed pr-${i}`, agoMin: 5 + i })),
      }, at(375).getTime());
      writeSituation(stateRoot, at(375), 60);
      await tick(375);

      const ledgerOk = readFileSync(join(agentHome(stateRoot, AUDITOR), 'audit', 'latest.md'), 'utf8');
      const tmOkRow = ledgerOk.split('\n').find(l => l.startsWith('| train-manager ')) ?? '';
      ctx.recorder.event('audit-ok-row', { row: tmOkRow });
      if (!tmOkRow.includes('| 충족 |')) return fail('expected-ok-kpi-after-recovery', { tmOkRow });
      if (tmOkRow.includes('거짓 초록') || tmOkRow.includes('아픔') || tmOkRow.includes('보기만 함')) {
        return fail('expected-no-false-green-or-sick-after-recovery', { tmOkRow });
      }

      // 4. Verify elan-sim scene AUD-FALSE-GREEN-CONTROL-KPI is green with knownDefect === null
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const simRes = await runElanSimFile(join(repoRoot, 'src/ux-sim/elan-sim/scenes/fleet-audit/AUD-FALSE-GREEN-CONTROL-KPI.yaml'), 'fleet-audit');
      const receipt = simRes.receipt;
      if (!receipt || receipt.verdict !== 'pass' || receipt.knownDefect !== null) {
        return fail('expected-elan-sim-scene-pass', { verdict: receipt?.verdict, knownDefect: receipt?.knownDefect });
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 0, costUsd: 0, timeMs: 1 });
      return { ok: true, notes: `${tmRow} | ${firstLine} | ${receipt.verdict}` };
    },
  },
];
