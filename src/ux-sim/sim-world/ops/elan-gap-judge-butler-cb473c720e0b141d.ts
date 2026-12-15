// SIM-WORLD supervisors · GOAL-ELAN-GAP-JUDGE-BUTLER-CB473C720E0B141D-PROOF
// Replays «graph judge-butler last ran 170m ago > 60m 상태로 capsule-scale 실행이 막혔으나 고를 수 있는 행동이 없음»
// through the listed judge-butler organ pass (runListedElan) and the real graph walk consumer (runListedGraphRefresh).
//   C1: the table offers judge-butler-graph-refresh; the queued pick walks the graph and a fresh receipt moves the breach.
//   E1: the same 170m breach with no refresh row makes the brain name missing-organ judge-butler-graph-refresh.
//   U1: after the receipt is fresh the next table no longer names judge-butler-graph-refresh.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentKpi } from '../../../loop-agent/v3/agent-yaml.js';
import { appendJsonl, readGraphOrgans, readMissingOrgans, elanContractPath, missingOrgansPath, writeContractFile, type ElanContractFile } from '../../../kit/elan-resident/contract.js';
import {
  CAPSULE_ORGAN_FILE, runListedElan, runListedGraphRefresh, scaleOrganRun, writeScaleOrganFile,
} from '../../../kit/elan-resident/declared.js';
import { takePulseElanPicks } from '../../../kit/elan-resident/pulse.js';
import type { ElanOrganDeps, ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-09T22:59:57.776Z');
const MIN = 60_000;
const STALE = 'graph judge-butler last ran 170m ago > 60m';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const SPEC: ElanResidentSpec = {
  selfCheck: { afterMin: 30 },
  brain: { model: 'brain-high', perHourMax: 4, timeoutSec: 90, picksMax: 1 },
  contract: {
    organs: { greens_per_hour: ['capsule-scale'] },
    graphOrgans: { 'capsule-scale': { graph: 'judge-butler', file: CAPSULE_ORGAN_FILE } },
    silenceBusEveryMin: 60, activationGraceMin: 30, repairTo: 'RUN-DOCTOR',
  },
};
const KPIS: AgentKpi[] = [
  { name: 'greens_per_hour', dir: 'at_least', target: 10, unit: '/h', ref: null, from: 'kpi.greensLastHour' },
];

function world(root: string, prompts: string[]) {
  const home = join(root, 'loop-agents', 'judge-butler');
  mkdirSync(home, { recursive: true });
  const files: ElanContractFile[] = [];
  const deps: ElanOrganDeps = {
    agentId: 'judge-butler', existence: '판정 집사',
    contract: {
      write: f => { files.push(f); writeContractFile(root, f); },
      missing: row => appendJsonl(missingOrgansPath(root), row),
    },
    brain: (_model: string, _timeoutMs: number) => ({ complete: async (_system: string, user: string) => {
      prompts.push(user);
      const line = user.split('\n').find(l => l.startsWith('- judge-butler-graph-refresh '));
      if (line) {
        return { model: 'fake-elan-brain', text: JSON.stringify({
          picks: [{ action: 'judge-butler-graph-refresh', target: 'judge-butler', why: '170m graph stale' }], missing: [],
        }) };
      }
      return { model: 'fake-elan-brain', text: JSON.stringify({
        picks: [],
        missing: [{ organ: 'judge-butler-graph-refresh', why: 'graph judge-butler last ran 170m ago > 60m 상태로 capsule-scale 실행이 막혔으나 고를 수 있는 행동이 없음' }],
      }) };
    } }) as ReturnType<ElanOrganDeps['brain']>,
    build: () => null,
  };
  return { home, files, deps };
}

function seedStale(home: string, now: Date) {
  const staleAt = new Date(now.getTime() - 170 * MIN);
  writeFileSync(join(home, 'elan-state.json'), JSON.stringify({ marks: { 'elan:since': staleAt.toISOString() }, acted: {}, failStreak: {} }));
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpi: { greensLastHour: 2 } }));
  writeScaleOrganFile(home, scaleOrganRun({ at: staleAt.toISOString(), executed: 12, signed: 1, failed: 11, queued: 171, receipts: [], causesTop: 3 }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-GAP-JUDGE-BUTLER-CB473C720E0B141D',
    title: '170m stale judge-butler graph → table offers judge-butler-graph-refresh, the walk refreshes the receipt, the brain stops naming it',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const seed = ctx.seed || 1;
      const now = new Date(T0.getTime() + seed * MIN);
      const graphOrgans = SPEC.contract!.graphOrgans!;

      const c1Root = join(ctx.universeRoot, `c1-s${seed}`);
      const prompts: string[] = [];
      const w = world(c1Root, prompts);
      seedStale(w.home, now);
      const beforeAgeMin = (now.getTime() - Date.parse(JSON.parse(readFileSync(join(w.home, CAPSULE_ORGAN_FILE), 'utf8')).at)) / MIN;
      if (beforeAgeMin !== 170) return fail('freshness-before', String(beforeAgeMin));
      const before = readGraphOrgans(graphOrgans, w.home, now.getTime(), 60);
      if (!before.declined['capsule-scale']?.includes(STALE)) {
        return fail('c1-stale-line', JSON.stringify(before.declined));
      }
      await runListedElan({
        agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: c1Root, home: w.home, now,
        spec: SPEC, kpis: KPIS, actions: ['mail'], ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: 60, deps: w.deps,
      });
      if (!prompts.at(-1)?.includes('- judge-butler-graph-refresh judge-butler')) {
        return fail('c1-table-missing-refresh', (prompts.at(-1) ?? '').slice(0, 400));
      }
      const contract = w.files.at(-1);
      if (!contract?.records.some(r => r.kind === 'missing-organ' && r.organ === 'capsule-scale')) {
        return fail('c1-no-missing-organ', JSON.stringify(contract?.records ?? []));
      }
      const picks = takePulseElanPicks(c1Root, 'judge-butler', now.getTime() + 1_000, 60);
      if (picks.map(p => `${p.action}:${p.target}`).join(',') !== 'judge-butler-graph-refresh:judge-butler') {
        return fail('c1-queued-pick', JSON.stringify(picks));
      }
      let walked = 0;
      const freshAt = new Date(now.getTime() + 1_000);
      const recovery = await runListedGraphRefresh({
        picks, agentId: 'judge-butler', graphOrgans, home: w.home, nowMs: freshAt.getTime(), maxAgeMin: 60,
        walk: async () => {
          walked += 1;
          writeScaleOrganFile(w.home, scaleOrganRun({
            at: freshAt.toISOString(), executed: 12, signed: 10, failed: 2, queued: 161, receipts: [], causesTop: 3,
          }));
          writeFileSync(join(w.home, 'last-tick.json'), JSON.stringify({ at: freshAt.toISOString(), kpi: { greensLastHour: 12 } }));
          return { ok: true };
        },
      });
      const afterAgeMin = (freshAt.getTime() - Date.parse(JSON.parse(readFileSync(join(w.home, CAPSULE_ORGAN_FILE), 'utf8')).at)) / MIN;
      if (afterAgeMin !== 0 || afterAgeMin >= beforeAgeMin || afterAgeMin > 60) return fail('freshness-after', String(afterAgeMin));
      ctx.recorder.event('freshness', { beforeAgeMin, afterAgeMin });
      if (walked !== 1 || recovery.refreshed !== true) return fail('c1-refresh-not-effective', `walked=${walked} refreshed=${recovery.refreshed}`);
      if (readGraphOrgans(graphOrgans, w.home, freshAt.getTime(), 60).declined['capsule-scale']) {
        return fail('c1-still-declined', JSON.stringify(readGraphOrgans(graphOrgans, w.home, freshAt.getTime(), 60).declined));
      }

      // U1: the next observed table has a fresh receipt, so the brain is not asked to name the refresh gap.
      const afterPrompts = prompts.length;
      await runListedElan({
        agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: c1Root, home: w.home,
        now: new Date(freshAt.getTime() + 1_000), spec: SPEC, kpis: KPIS, actions: ['mail'],
        ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: 60, deps: w.deps,
      });
      const namedAfter = prompts.slice(afterPrompts).some(p => p.includes('judge-butler-graph-refresh'));
      const stillMissing = w.files.at(-1)?.records.some(r => r.kind === 'missing-organ' && (r.organ === 'capsule-scale' || r.organ === 'judge-butler-graph-refresh'));
      if (namedAfter || stillMissing) return fail('u1-still-names-refresh', `named=${namedAfter} records=${JSON.stringify(w.files.at(-1)?.records)}`);
      if (readMissingOrgans(c1Root).some(m => m.source === 'brain' && m.organ === 'judge-butler-graph-refresh')) {
        return fail('u1-brain-named-after-refresh', JSON.stringify(readMissingOrgans(c1Root)));
      }

      // E1: the same 170m breach, but the closed action table has no refresh row → the brain names the missing organ.
      const e1Root = join(ctx.universeRoot, `e1-s${seed}`);
      const e1Prompts: string[] = [];
      const e1 = world(e1Root, e1Prompts);
      seedStale(e1.home, now);
      const e1Deps: ElanOrganDeps = {
        ...e1.deps,
        brain: (_model: string, _timeoutMs: number) => ({ complete: async (_system: string, user: string) => {
          e1Prompts.push(user);
          return { model: 'fake-elan-brain', text: JSON.stringify({
            picks: [],
            missing: [{ organ: 'judge-butler-graph-refresh', why: 'graph judge-butler last ran 170m ago > 60m 상태로 capsule-scale 실행이 막혔으나 고를 수 있는 행동이 없음' }],
          }) };
        } }) as ReturnType<ElanOrganDeps['brain']>,
      };
      const real = runListedElan;
      const withoutRefresh = (async (input: Parameters<typeof runListedElan>[0]) => real({
        ...input,
        deps: {
          ...input.deps,
          brain: (model: string, timeoutMs: number) => ({ complete: async (system: string, user: string) => {
            const stripped = user.split('\n').filter(line => !line.startsWith('- judge-butler-graph-refresh ')).join('\n');
            const llm = input.deps.brain(model, timeoutMs);
            if (!llm) return { text: '', model: 'none' };
            return llm.complete(system, stripped);
          } }) as ReturnType<ElanOrganDeps['brain']>,
        },
      })) as typeof runListedElan;
      await withoutRefresh({
        agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: e1Root, home: e1.home, now,
        spec: SPEC, kpis: KPIS, actions: ['mail'], ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: 60, deps: e1Deps,
      });
      const promptHasRefresh = e1Prompts.some(p => p.includes('- judge-butler-graph-refresh '));
      const brainNamed = readMissingOrgans(e1Root).some(m => m.source === 'brain' && m.organ === 'judge-butler-graph-refresh');
      if (promptHasRefresh || !brainNamed) {
        return fail('e1-pinned-negative', `promptHasRefresh=${promptHasRefresh} brainNamed=${brainNamed} prompts=${e1Prompts.length}`);
      }
      if (!existsSync(elanContractPath(c1Root, 'judge-butler'))) return fail('c1-no-contract-file', elanContractPath(c1Root, 'judge-butler'));
      const written = JSON.parse(readFileSync(elanContractPath(c1Root, 'judge-butler'), 'utf8')) as ElanContractFile;
      if (!written.records) return fail('c1-contract-unreadable', 'no records');
      return { ok: true };
    },
  },
];
