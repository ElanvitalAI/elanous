import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { world } from './canary-doors.js';
import { liveFlowPorts } from '../../../land-graph/goal-flow/live.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-WALK-NAMES-WHO-LANDED', title: 'A goal walk says who landed its PR, also when it rode on the count of the fleet', async run(ctx) {
  const system = 50504, fleet = 50505, late = 50506, hand = 50510; // not-policy: synthetic PRs
  const w = await world(ctx.universeRoot), { stateRoot, repo } = w.paths;
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  const count = (name: string, prs: number[]) => writeFileSync(join(stateRoot, 'land-graph', name), JSON.stringify({ rev: 1, prs }));
  for (const pr of [system, fleet, late, hand]) git('update-ref', 'refs/heads/main', git('commit-tree', 'refs/heads/main^{tree}', '-p', 'refs/heads/main', '-m', `docs: sim (#${pr})`));
  count('system-landings.json', [system]); count('fleet-landings.json', [fleet]);
  const who = async (pr: number, sleep = async () => {}) => { const a = await liveFlowPorts(stateRoot, repo, { pr, wait: true }, `run-${pr}`, { sleep }).landed({ pr, head: w.heads.get(pr)! }); return a.ok && a.landed ? a.hand ? 'hand' : 'system' : 'not landed'; };
  const got = { system: await who(system), fleet: await who(fleet), late: await who(late, async () => count('fleet-landings.json', [fleet, late])), hand: await who(hand) };
  ctx.recorder.event('land.goal-walk-who', got);
  return got.system === 'system' && got.fleet === 'system' && got.late === 'system' && got.hand === 'hand' ? { ok: true } : { ok: false, reason: 'the walk named the wrong lander', diff: JSON.stringify(got) };
} }];
