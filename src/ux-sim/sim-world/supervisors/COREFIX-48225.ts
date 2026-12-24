import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { loadCard } from '../../../loop-agent/card.js';
import type { AgentBody } from '../../../loop-agent/runtime.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { valueReading, withElanOrgans, type ElanResidentSpec, type ElanContractFile } from '../../../kit/elan-resident/index.js';
import { LADDER_ORGAN, liveLadder } from '../../../kit/elan-resident/ladder.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const base = new Date('2026-12-19T00:00:00Z');
const at = (minutes: number) => new Date(base.getTime() + minutes * 60_000);
const policy = loadElanLedgerPolicy();
const noPolicy = { ...policy, elanContract: undefined };
const card = loadCard('dsp');
const compiled = lintAgentDir(join(import.meta.dir, '../../../../graphs/loop-agents/dsp'), { triggersDir: join(import.meta.dir, '../../../../graphs/triggers') }).compiled!;
const spec = (compiled as unknown as { elan: ElanResidentSpec }).elan;
const actions = Object.fromEntries([...compiled.actions.map(a => a.id), ...Object.keys(spec.contract?.graphOrgans ?? {})].map(a => [a, { describe: a, run: () => ({ ok: true, line: 'ok' }) }]));
const rows = (root: string) => readRx(rxPath(root, 'organ', { organ: LADDER_ORGAN }, policy));

async function run(ctx: SimWorldScenarioContext) {
  const errors: string[] = [];
  const check = (part: string, label: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(actual)) errors.push(`${part}: ${label}, expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const request = (kpi: string, kind: 'bodyless' | 'blind' = 'bodyless') => ({ kind, agent: 'dsp', kpi, actor: 'DSP', dir: 'at_least' as const, target: 15, symptom: 'test' });
  const tick = async (root: string, withPolicy: boolean, stageValue: number, contracts: ElanContractFile[], residentSpec = spec) => {
    const inner: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [], elan: { demand: 0, demandLine: 'sim', choices: [], kpis: [] } }) as never, plan: () => [], actions };
    const resident = withElanOrgans(inner, residentSpec, {
      agentId: 'dsp', existence: 'DSP', brain: () => ({ async complete() { return { model: 'sim', text: '{"picks":[],"missing":[]}' }; } }),
      contract: { ladder: liveLadder(root, withPolicy ? policy : noPolicy), write: f => { contracts.push(f); }, missing: () => undefined, measureOwner: () => null },
      stageContract: () => ({ rows: [{ kpi: { name: 'conductor_feature_queue', dir: 'at_least', target: 15, reading: valueReading(stageValue) }, breached: stageValue < 15 }], breaches: stageValue < 15 ? ['stage breach'] : [], line: 'stage' }),
      receipt: () => undefined, repair: () => 1, owners: () => ['DSP', 'GUARDIAN', 'OP'],
    });
    await resident.observe({ now: at(120), card, state: { acted: {}, marks: {} }, recall: null, level: 'live' } as unknown as Parameters<AgentBody['observe']>[0]);
  };
  // Old rows are actually opened under the original policy, before the policy disappears.
  for (const [part, value, expected] of [['C1', 20, 'verified'], ['U1', 11, 'handoff']] as const) {
    const root = join(ctx.universeRoot, part);
    const opened = liveLadder(root, policy).open(request('conductor_feature_queue'), at(0));
    check(part, 'the old row was opened under the policy', true, !!opened);
    await tick(root, false, value, [], { ...spec, contract: undefined });
    const status = rows(root).find(r => r.id === opened?.id)?.status ?? 'missing';
    check(part, value === 20 ? 'recovered old row status' : 'overdue old row status', expected, status);
    if (value === 20) check('E1', 'policy removal still verifies the old row', 'verified', status);
  }
  const contractRoot = join(ctx.universeRoot, 'contract');
  const contractRow = liveLadder(contractRoot, policy).open(request('conductor_feature_queue'), at(0));
  await tick(contractRoot, false, 11, []);
  check('C1', 'contract resident sweeps an overdue old row', 'handoff', rows(contractRoot).find(r => r.id === contractRow?.id)?.status ?? 'missing');
  const bareRoot = join(ctx.universeRoot, 'bare');
  const blind = liveLadder(bareRoot, policy).open(request(card.kpi.name, 'blind'), at(0));
  const bare: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }) as never, plan: () => [], actions: {} };
  const resident = withElanOrgans(bare, { ...spec, contract: undefined }, { agentId: 'dsp', existence: 'DSP', brain: () => null,
    contract: { ladder: liveLadder(bareRoot, noPolicy), write: () => undefined, missing: () => undefined, measureOwner: () => null } });
  await resident.observe({ now: at(1), card, state: { acted: {}, marks: { [`elan:blind:${card.kpi.name}`]: '1' } }, recall: null, level: 'live' } as unknown as Parameters<AgentBody['observe']>[0]);
  check('C1', 'bare resident closes a recovered blind row', 'verified', rows(bareRoot).find(r => r.id === blind?.id)?.status ?? 'missing');
  const ordinary = join(ctx.universeRoot, 'ordinary');
  await tick(ordinary, true, 11, []);
  check('E1', 'policy present opens one stage row', 1, rows(ordinary).filter(r => r.kpi === 'conductor_feature_queue').length);
  const absent = join(ctx.universeRoot, 'absent'); const contracts: ElanContractFile[] = [];
  await tick(absent, false, 11, contracts);
  check('E1', 'policy absent opens no stage row', 0, rows(absent).filter(r => r.kpi === 'conductor_feature_queue').length);
  const records = contracts.flatMap(c => c.records as ReadonlyArray<Record<string, unknown>>);
  check('E1', 'policy absent preserves unassigned missing record', true, records.some(r => r.kind === 'missing-organ' && r.organ === 'conductor_feature_queue:unassigned'));
  return errors.length ? simWorldFailure(errors.join('\u2028'), 'COREFIX-48225') : { ok: true as const };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-48225', title: 'Existing ladder rows survive removal of the policy', run }];
