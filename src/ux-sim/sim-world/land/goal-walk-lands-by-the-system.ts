import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';
import { world } from './canary-doors.js';
import { liveFlowPorts } from '../../../land-graph/goal-flow/live.js';
import { systemTakes } from '../../../land-graph/train/live.js';
import { readUrgent, urgentFile } from '../../../land-graph/train/urgent.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-WALK-LANDS-BY-THE-SYSTEM', title: 'A PR that a goal walk took through every gate is landed by the system, whatever its number', async run(ctx) {
  const walked = 50575, guarded = 50595, other = 50596; // not-policy: synthetic PRs. Any share above 0 reaches every number; kinds still decide.
  const w = await world(ctx.universeRoot, '100', { [walked]: 'docs/walked.md', [guarded]: 'src/land-graph/guarded.ts', [other]: 'docs/other.md' });
  w.setNow('system_share_pct', 60); w.setNow('urgent_first.on', 1);
  const head = (pr: number) => w.heads.get(pr)!, owner = (pr: number) => systemTakes(w.paths, pr, head(pr)) ? 'hand' : 'system';
  const walk = (pr: number, wait = true) => liveFlowPorts(w.paths.stateRoot, w.paths.repo, { pr, wait }, `run-${pr}`);
  w.setNow('system_share_pct', 0); const offFirst = owner(walked); w.setNow('system_share_pct', 60); const before = owner(walked);
  const shadow = await walk(walked, false).landed({ pr: walked, head: head(walked) }), quiet = !existsSync(urgentFile(w.paths.stateRoot)) && owner(walked) === 'system';
  const ports = walk(walked), first = await ports.landed({ pr: walked, head: head(walked) }); await ports.landed({ pr: walked, head: head(walked) });
  await walk(guarded).landed({ pr: guarded, head: head(guarded) });
  const got = { before, shadow: shadow.ok, quiet, first: first.ok ? 'landed' : first.code, walked: owner(walked), guarded: owner(guarded), other: owner(other), rows: readUrgent(w.paths.stateRoot).filter(r => r.pr === walked).length };
  w.setNow('system_share_pct', 0); const off = owner(walked);
  w.setNow('system_share_pct', 60); await ports.landed({ pr: walked, head: head(other) }); const moved = owner(walked), asked = readUrgent(w.paths.stateRoot).filter(r => r.pr === walked).map(r => r.head).join() === head(other);   // the walk goes on with a new head: the old one is nobody's request
  // It landed by another way before the walk came to it: nothing is asked.
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: w.paths.repo, encoding: 'utf8' }).trim();
  git('update-ref', 'refs/heads/main', git('commit-tree', 'refs/heads/main^{tree}', '-p', 'refs/heads/main', '-m', `docs: other (#${other})`));
  const done = await walk(other).landed({ pr: other, head: head(other) }), landed = done.ok && done.landed === true && !readUrgent(w.paths.stateRoot).some(r => r.pr === other);
  ctx.recorder.event('land.goal-walk-owner', { ...got, off, moved, asked, landed });
  return offFirst === 'hand' && before === 'system' && shadow.ok && quiet && got.first === 'pending' && got.walked === 'system' && got.guarded === 'hand' && got.other === 'system' && got.rows === 1 && off === 'hand' && moved === 'system' && asked && landed
    ? { ok: true } : { ok: false, reason: 'the system did not take exactly the heads that a walk brought to the landing', diff: JSON.stringify({ ...got, off, moved, asked, landed }) };
} }];
