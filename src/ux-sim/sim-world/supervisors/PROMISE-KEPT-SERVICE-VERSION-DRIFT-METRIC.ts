import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPulseElan } from '../../../kit/elan-resident/pulse.js';
import { liveElanOrganDeps } from '../../../kit/elan-resident/live.js';
import type { ElanOrganDeps, ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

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

type Build = { runningSha: string | null; startedAtMs: number; deployedSha: string; deployedAtMs: number };
type PulseRun = Awaited<ReturnType<typeof runPulseElan>> & { audit: unknown[] };

function writeResidentFacts(root: string, build: Build): void {
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'ledger.json'), JSON.stringify([{ name: 'msg-sse', attrs: { runningSha: build.runningSha, startedAtMs: build.startedAtMs } }]));
  mkdirSync(join(root, 'els', 'holders'), { recursive: true });
  writeFileSync(join(root, 'els', 'holders', 'trigger-runner.json'), JSON.stringify({ holderSourceHead: build.runningSha, holderStartedAt: build.startedAtMs }));
}

async function pulse(component: 'service' | 'trigger-runner', build: Build, root: string,
  cards: Array<{ key: string; to: string; line: string }>): Promise<PulseRun> {
  const audit: unknown[] = [];
  const live = liveElanOrganDeps(component, root, component);
  const deps: ElanOrganDeps = {
    ...live,
    build: () => build,
    contract: {
      ...live.contract,
      write: row => { audit.push(row); live.contract?.write?.(row); },
    },
    repair: (key, to, line) => { cards.push({ key, to, line }); return cards.length; },
  };
  const input = { agentId: component, address: component.toUpperCase(), supervisor: 'OP', now,
    kpi: { name: 'health', target: 0, dir: 'at_most' as const, unit: 'count' }, value: 0,
    facts: [], facet: { demand: 0, demandLine: '-', choices: [] }, acted: {}, actions: [] };
  const result = await runPulseElan(spec, deps, input, root);
  return { ...result, audit };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SERVICE-VERSION-DRIFT-METRIC',
  title: 'The shipped resident pulse exposes service version drift in dashboard and audit',
  async run(ctx: SimWorldScenarioContext) {
    const cards: Array<{ key: string; to: string; line: string }> = [];
    const root = join(ctx.universeRoot, 'nexus');
    const staleBuild = { runningSha: STALE_SHA, startedAtMs: staleStartedAtMs, deployedSha: CURRENT_SHA, deployedAtMs };
    const currentBuild = { runningSha: CURRENT_SHA, startedAtMs: currentStartedAtMs, deployedSha: CURRENT_SHA, deployedAtMs };
    writeResidentFacts(root, staleBuild);
    const staleService = await pulse('service', staleBuild, root, cards);
    const staleRunner = await pulse('trigger-runner', staleBuild, root, cards);
    writeResidentFacts(root, currentBuild);
    const currentService = await pulse('service', currentBuild, root, cards);
    const currentRunner = await pulse('trigger-runner', currentBuild, root, cards);
    const dashboard = [staleService.facts.join('\n'), staleRunner.facts.join('\n'), currentService.facts.join('\n'), currentRunner.facts.join('\n')].join('\n');
    const audit = [staleService.audit, staleRunner.audit, currentService.audit, currentRunner.audit].map(value => JSON.stringify(value)).join('\n');
    ctx.recorder.event('promise-kept-service-version-drift', { dashboard, audit, cards });
    const staleCount = (audit.match(/"versionDriftComponent":\{"count":1,"observable":true/g) ?? []).length;
    if (staleCount !== 2 || !audit.includes('version drift 0') || !dashboard.includes('version drift 2') || !dashboard.includes('version drift 0'))
      return simWorldFailure(`dashboard must aggregate two stale and two current pulses while audit exposes both shipped stale rows: ${JSON.stringify({ dashboard, audit })}`);
    return { ok: true };
  },
}];
