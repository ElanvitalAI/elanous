// OP-ELAN-ORGAN-DECL scene (내부 문서 `ELAN-COORDINATOR` §4c): the OP organ is a valid live resident organ whose captain is COS,
// it forms on rows COS admitted to OP (`decision: op` in <state>/cos/intake.jsonl) and ignores rows COS sent straight to an owner,
// it stays formed when the window is empty (resident — no «all done» dissolve), and the captain falls to the next sensing member
// when COS goes down after forming (before forming, a down COS keeps the organ dormant and cos-door's stale_mode carries OP intake). Expectations are independent literals (the 12-07 night: 2 OP rows · 3 owner-direct rows).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { liveOrganFacts } from '../../../kit/elan-organ/sources.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/tick.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-07T01:00:00+09:00');

function writeContract(root: string, agent: string) {
  const dir = join(root, 'loop-agents', agent);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'elan-contract.json'), JSON.stringify({ agent }));
}

export async function runOrganForm(root: string) {
  const organ = loadOrgans().find(o => o.name === 'op');
  if (!organ?.spec) return { failures: [`organ op unavailable: ${organ?.errors.join('; ') ?? 'missing'}`] };
  const spec = organ.spec;
  mkdirSync(join(root, 'cos'), { recursive: true });
  const at = (min: number) => NOW.getTime() - min * 60_000;
  const rows = [
    { id: 'crown-1', at: at(50), decision: 'op', sender: 'CEO' },
    { id: 'kpi-1', at: at(30), decision: 'op', sender: 'PULSE' },
    { id: 'dsp-1', at: at(40), decision: 'direct', sender: 'DSP' },
    { id: 'dsp-2', at: at(20), decision: 'fold', sender: 'DSP' },
    { id: 'td-1', at: at(10), decision: 'defer', sender: 'TRAIN-MANAGER' },
  ];
  writeFileSync(join(root, 'cos', 'intake.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  for (const agent of ['steward-mail', 'fed-auditor', 'run-doctor']) writeContract(root, agent);

  const facts = await liveOrganFacts(spec, root, NOW);
  const formed = await organTick(spec, null, facts, emptyBoard(), NOW);
  const quietFacts = { ...facts, pending: [] };
  const later = new Date(NOW.getTime() + 120 * 60_000);
  const quiet = await organTick(spec, formed.state, quietFacts, formed.board, later);
  const cosDown = await organTick(spec, formed.state, { ...facts, members: { ...facts.members, convener: 'down' as const } }, formed.board, new Date(NOW.getTime() + 5 * 60_000));
  const moveKinds = (r: typeof formed) => r.moves.map(m => m.kind);

  const failures: string[] = [];
  if (organ.errors.length) failures.push(`organ errors: ${organ.errors.join('; ')}`);
  if (spec.level !== 'live') failures.push(`level ${spec.level}`);
  const convener = spec.members.find(m => m.role === 'convener');
  if (convener?.agent !== 'steward-mail' || convener.label !== 'COS') failures.push('captain is not COS');
  if (spec.captain.order[0] !== 'convener') failures.push('COS is not first in captain.order');
  if (spec.dissolve.whenAllDone || spec.dissolve.onBudgetExhausted) failures.push('organ is not resident');
  if (!spec.signals.topics.includes('op.think')) failures.push('op.think topic missing');
  const pendingIds = (facts.pending ?? []).map(u => u.id).sort();
  if (JSON.stringify(pendingIds) !== JSON.stringify(['crown-1', 'kpi-1'])) failures.push(`pending ${pendingIds.join(',')}`);
  if (formed.state.captain?.role !== 'convener') failures.push(`captain ${formed.state.captain?.role ?? 'none'}`);
  if (!moveKinds(formed).includes('convene')) failures.push(`no convene move (${moveKinds(formed).join(',')})`);
  if (moveKinds(quiet).includes('dissolve')) failures.push('resident organ dissolved on an empty window');
  if (cosDown.state.captain?.role !== 'bottleneck' && cosDown.state.captain?.role !== 'org-sensor') failures.push(`COS-down captain ${cosDown.state.captain?.role ?? 'none'}`);
  return { failures, pending: pendingIds, captain: formed.state.captain, moves: moveKinds(formed), quiet: moveKinds(quiet), cosDown: cosDown.state.captain };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'organ-form',
  title: 'The OP organ forms around COS on OP-admitted intake rows and stays resident',
  async run(ctx) {
    const scene = await runOrganForm(ctx.universeRoot);
    ctx.recorder.event('op.organ', scene);
    return scene.failures.length ? { ok: false, diff: scene.failures.join(', ') } : { ok: true };
  },
}];
