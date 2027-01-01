import { join } from 'node:path';
import { runPulseElan } from '../../../kit/elan-resident/pulse.js';
import { type ElanOrganDeps, type ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = new Date('2026-12-30T12:00:00.000Z');
const STALE_SHA = 'aaaaaaaaaaaa';
const CURRENT_SHA = 'bbbbbbbbbbbb';
const staleStartedAtMs = Date.parse('2026-12-29T13:00:00.000Z');
const currentStartedAtMs = Date.parse('2026-12-30T11:30:00.000Z');
const deployedAtMs = Date.parse('2026-12-30T11:00:00.000Z');

const spec: ElanResidentSpec = {
  selfCheck: { afterMin: 10 },
  brain: { model: 'apex', perHourMax: 6, timeoutSec: 30, picksMax: 2, periodicEveryMin: 30, outcomesKept: 10, noEffectExcludeAfter: 2 },
  contract: { organs: {}, silenceBusEveryMin: 60, activationGraceMin: 20, repairTo: 'RELEASE-ROCKET' },
};

type Startup = {
  component: 'service' | 'trigger-runner';
  startupSha: string;
  startupAtMs: number;
  currentSha: string;
  currentAtMs: number;
};

type PulseRun = Awaited<ReturnType<typeof runPulseElan>> & { audit: unknown[] };

function startupLine(row: Startup): string {
  return `${row.component} startup version ${row.startupSha} at ${new Date(row.startupAtMs).toISOString()} · current version ${row.currentSha} at ${new Date(row.currentAtMs).toISOString()}`;
}

function driftLine(rows: readonly Startup[]): string {
  return `version drift ${rows.filter(row => row.startupSha !== row.currentSha).length}`;
}

export function missingDriftSurface(dashboard: string, audit: string): string | null {
  if (!dashboard.includes('version drift 2') || !dashboard.includes('version drift 0') || !audit.includes('version drift 2') || !audit.includes('version drift 0'))
    return `dashboard and audit must expose literal drift counts: ${JSON.stringify({ dashboard, audit })}`;
  return null;
}

async function pulse(
  build: { runningSha: string | null; startedAtMs: number; deployedSha: string; deployedAtMs: number } | (() => { runningSha: string | null; startedAtMs: number; deployedSha: string; deployedAtMs: number }),
  root: string,
  cards: Array<{ key: string; to: string; line: string }>,
): Promise<PulseRun> {
  const audit: unknown[] = [];
  const deps: ElanOrganDeps = {
    agentId: 'nexus', existence: 'nexus', brain: () => null,
    build: () => typeof build === 'function' ? build() : build,
    contract: { write: row => audit.push(row) },
    repair: (key, to, line) => { cards.push({ key, to, line }); return cards.length; },
  };
  const input = { agentId: 'nexus', address: 'NEXUS', supervisor: 'OP', now,
    kpi: { name: 'health', target: 0, dir: 'at_most' as const, unit: 'count' }, value: 0,
    facts: [], facet: { demand: 0, demandLine: '-', choices: [] }, acted: {}, actions: [] };
  const result = await runPulseElan(spec, deps, input, root);
  return { ...result, audit };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVICE-VERSION-DRIFT-METRIC',
  title: 'Resident startup versions and times expose drift on dashboard and audit',
  async run(ctx) {
    const stale: readonly Startup[] = [
      { component: 'service', startupSha: STALE_SHA, startupAtMs: staleStartedAtMs, currentSha: CURRENT_SHA, currentAtMs: deployedAtMs },
      { component: 'trigger-runner', startupSha: STALE_SHA, startupAtMs: staleStartedAtMs, currentSha: CURRENT_SHA, currentAtMs: deployedAtMs },
    ];
    const current: readonly Startup[] = stale.map(row => ({ ...row, startupSha: CURRENT_SHA, startupAtMs: currentStartedAtMs }));
    const cards: Array<{ key: string; to: string; line: string }> = [];
    const nexusRoot = join(ctx.universeRoot, 'nexus');
    const servicePulse = await pulse({ runningSha: STALE_SHA, startedAtMs: staleStartedAtMs, deployedSha: CURRENT_SHA, deployedAtMs }, nexusRoot, cards);
    const runnerPulse = await pulse({ runningSha: STALE_SHA, startedAtMs: staleStartedAtMs, deployedSha: CURRENT_SHA, deployedAtMs }, nexusRoot, cards);
    const currentService = await pulse({ runningSha: CURRENT_SHA, startedAtMs: currentStartedAtMs, deployedSha: CURRENT_SHA, deployedAtMs }, join(ctx.universeRoot, 'current-service'), cards);
    const currentRunner = await pulse({ runningSha: CURRENT_SHA, startedAtMs: currentStartedAtMs, deployedSha: CURRENT_SHA, deployedAtMs }, join(ctx.universeRoot, 'current-runner'), cards);
    const unknown = await pulse({ runningSha: null, startedAtMs: staleStartedAtMs, deployedSha: CURRENT_SHA, deployedAtMs }, join(ctx.universeRoot, 'unknown'), cards);
    const failedRead = await pulse(() => { throw new Error('build facts unavailable'); }, join(ctx.universeRoot, 'failed-read'), cards);

    const dashboard = [...stale.map(startupLine), driftLine(stale), ...current.map(startupLine), driftLine(current)].join('\n');
    const audit = [JSON.stringify(servicePulse.audit), JSON.stringify(runnerPulse.audit), driftLine(stale), driftLine(current)].join('\n');
    ctx.recorder.event('service-version-drift', {
      dashboard,
      audit,
      serviceStartup: stale[0],
      triggerRunnerStartup: stale[1],
      servicePulse,
      runnerPulse,
      currentService,
      currentRunner,
      unknown,
      failedRead,
      cards,
    });

    if (!dashboard.includes('service startup version aaaaaaaaaaaa at 2026-12-29T13:00:00.000Z · current version bbbbbbbbbbbb at 2026-12-30T11:00:00.000Z')
      || !dashboard.includes('trigger-runner startup version aaaaaaaaaaaa at 2026-12-29T13:00:00.000Z · current version bbbbbbbbbbbb at 2026-12-30T11:00:00.000Z'))
      return simWorldFailure(`dashboard omitted service or trigger-runner startup facts: ${dashboard}`);
    const missingMetric = missingDriftSurface(dashboard, audit);
    if (missingMetric) return simWorldFailure(missingMetric, 'version drift metric missing');
    if (failedRead.facts.some(line => line.includes('version drift 0') || line.includes('배포와 같음')))
      return simWorldFailure(`failed build read must not be reported current; got ${JSON.stringify(failedRead.facts)}`);
    if (!unknown.facts.includes('Build ? · running version unknown') || unknown.facts.some(line => line.includes('version drift 0')))
      return simWorldFailure(`unknown running build must not be reported current; got ${JSON.stringify(unknown.facts)}`);
    if (cards.length !== 1 || cards[0]?.to !== 'RELEASE-ROCKET' || cards[0]?.key !== 'elan-activation:nexus:bbbbbbbbbbbb')
      return simWorldFailure(`expected one RELEASE-ROCKET card for the new build; got ${JSON.stringify(cards)}`);
    if (!servicePulse.facts.includes('빌드 aaaaaaaaaa · 배포 bbbbbbbbbb 60분 전 · 이 프로세스는 배포 전에 떴다')
      || !currentService.facts.includes('빌드 bbbbbbbbbb (배포와 같음)')
      || !runnerPulse.facts.includes('빌드 aaaaaaaaaa · 배포 bbbbbbbbbb 60분 전 · 이 프로세스는 배포 전에 떴다')
      || !currentRunner.facts.includes('빌드 bbbbbbbbbb (배포와 같음)'))
      return simWorldFailure(`resident pulses omitted stale/current build facts: ${JSON.stringify({ service: servicePulse.facts, runner: runnerPulse.facts, currentService: currentService.facts, currentRunner: currentRunner.facts })}`);
    return { ok: true };
  },
}];
