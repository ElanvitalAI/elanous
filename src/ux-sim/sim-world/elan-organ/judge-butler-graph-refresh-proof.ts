// ELAN-GAP-JUDGE-BUTLER: executable 170m stale-graph recovery scene.
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentKpi } from '../../../loop-agent/v3/agent-yaml.js';
import { readGraphOrgans } from '../../../kit/elan-resident/contract.js';
import { runListedElan, runListedGraphRefresh, writeScaleOrganFile, scaleOrganRun, CAPSULE_ORGAN_FILE } from '../../../kit/elan-resident/declared.js';
import { takePulseElanPicks } from '../../../kit/elan-resident/pulse.js';
import type { ElanContractFile, ElanResidentSpec, ElanOrganDeps } from '../../../kit/elan-resident/index.js';

export async function judgeButlerGraphRefreshProof(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'judge-butler-refresh-'));
  const home = join(root, 'loop-agents', 'judge-butler');
  mkdirSync(home, { recursive: true });
  const at = new Date('2026-12-06T04:00:00.000Z');
  const now = new Date(at.getTime() + 170 * 60_000);
  const spec: ElanResidentSpec = {
    selfCheck: { afterMin: 30 }, brain: { model: 'brain-high', perHourMax: 2, timeoutSec: 90, picksMax: 1 },
    contract: { organs: { greens_per_hour: ['capsule-scale'] },
      graphOrgans: { 'capsule-scale': { graph: 'judge-butler', file: CAPSULE_ORGAN_FILE } },
      silenceBusEveryMin: 60, activationGraceMin: 30, repairTo: 'RUN-DOCTOR' },
  };
  const kpis: AgentKpi[] = [{ name: 'greens_per_hour', dir: 'at_least', target: 10, unit: '/h', ref: null, from: 'kpi.greensLastHour' }];
  const files: ElanContractFile[] = [];
  let prompt = '';
  const deps: ElanOrganDeps = { agentId: 'judge-butler', existence: '판정 집사',
    brain: (_model: string, _timeoutMs: number) => ({ complete: async (_system: string, user: string) => {
      prompt = user;
      return { text: JSON.stringify({ picks: [{ action: 'judge-butler-graph-refresh', target: 'judge-butler', why: '170m graph stale' }], missing: [] }) };
    } }) as ReturnType<ElanOrganDeps['brain']>,
    contract: { write: f => files.push(f) }, build: () => null };
  const graphOrgans = spec.contract!.graphOrgans!;
  writeFileSync(join(home, 'elan-state.json'), JSON.stringify({ marks: { 'elan:since': at.toISOString() }, acted: {}, failStreak: {} }));
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpi: { greensLastHour: 2 } }));
  writeScaleOrganFile(home, scaleOrganRun({ at: at.toISOString(), executed: 12, signed: 1, failed: 11, queued: 171, receipts: [], causesTop: 3 }));
  // This is the actual 170-minute missing-organ reader used by the listed pass.
  const before = readGraphOrgans(graphOrgans, home, now.getTime(), 60);
  assert.match(before.declined['capsule-scale'], /graph judge-butler last ran 170m ago > 60m/);
  await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: root, home, now,
    spec, kpis, actions: ['mail'], ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: 60, deps });
  assert.match(prompt, /judge-butler-graph-refresh/);
  assert.ok(files.at(-1)!.records.some(r => r.kind === 'missing-organ'));
  const picks = takePulseElanPicks(root, 'judge-butler', now.getTime() + 1_000, 60);
  assert.deepEqual(picks.map(p => `${p.action}:${p.target}`), ['judge-butler-graph-refresh:judge-butler']);
  let walked = 0;
  const recovery = await runListedGraphRefresh({ picks, agentId: 'judge-butler', graphOrgans, home,
    nowMs: now.getTime() + 1_000, maxAgeMin: 60, walk: async () => {
      walked++;
      writeScaleOrganFile(home, scaleOrganRun({ at: new Date(now.getTime() + 1_000).toISOString(),
        executed: 12, signed: 10, failed: 2, queued: 161, receipts: [], causesTop: 3 }));
      return { ok: true };
    } });
  assert.equal(walked, 1);
  assert.equal(recovery.refreshed, true);
  assert.equal(readGraphOrgans(graphOrgans, home, now.getTime() + 1_000, 60).declined['capsule-scale'], undefined);
  // The next observed table has no breached graph; the brain has no refresh-gap to name.
  prompt = '';
  await runListedElan({ agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: root, home,
    now: new Date(now.getTime() + 2_000), spec, kpis, actions: ['mail'], ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: 60, deps });
  assert.ok(!files.at(-1)!.records.some(r => r.kind === 'missing-organ'));
  assert.doesNotMatch(prompt, /judge-butler-graph-refresh/);
}

if (import.meta.main) {
  await judgeButlerGraphRefreshProof();
  console.log('GREEN judge-butler-graph-refresh 170m scene');
}
