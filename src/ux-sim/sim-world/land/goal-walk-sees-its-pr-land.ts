import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cancel } from '../../../kit/gate-desk/index.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import type { FlowRow } from '../../../land-graph/goal-flow/index.js';
import { liveFlowPorts, runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './canary-doors.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-WALK-SEES-ITS-PR-LAND', title: 'A PR that lands while its walk waits for a check is a finished goal, a PR that is closed is not', async run(ctx) {
  const merged = 50504, closed = 50510; // not-policy: synthetic PRs
  const w = await world(ctx.universeRoot), { stateRoot, repo } = w.paths;
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
  const walk = async (pr: number) => {
    const rows: FlowRow[] = [], ports = liveFlowPorts(stateRoot, repo, { pr, wait: true }, `run-${pr}`, { sleep: async () => {} }), head = w.heads.get(pr)!;
    // The desk takes the check back because the PR is no longer open.
    const checks = async () => {
      const store = liveDeskStore(stateRoot);
      const first = await ports.gate('checks', { pr, head });
      for (const job of store.list('cheap-check-').filter(j => j.params.pr === String(pr))) cancel(store, job.key, Date.now(), undefined, { by: 'gate-desk', why: `pr-closed: #${pr} is not open (merged or closed)` });
      if (pr === merged) { git('update-ref', 'refs/heads/main', git('commit-tree', 'refs/heads/main^{tree}', '-p', 'refs/heads/main', '-m', `docs: sim (#${pr})`)); writeFileSync(join(stateRoot, 'land-graph', 'system-landings.json'), JSON.stringify({ rev: 1, prs: [pr] })); }
      return first.ok ? first : ports.gate('checks', { pr, head });
    };
    const r = await runGoalFlow({ ...ports, implemented: async () => pr, headOf: async () => head, rows: () => rows, record: row => { rows.push(row); },
      gate: async (name, work) => name === 'checks' ? checks() : ports.gate(name, work), confirm: async () => ({ ok: true, evidence: 'main is green' }) }, true);
    return { green: r.green, path: r.run.path.join('>'), checks: rows.find(x => x.node === 'checks') };
  };
  const landed = await walk(merged), gone = await walk(closed);
  const got = { landed: landed.path, at: landed.checks?.outcome, hand: landed.checks?.hand ?? null, green: landed.green, gone: gone.path, why: gone.checks?.code };
  ctx.recorder.event('land.goal-walk-sees-land', got);
  return landed.green && got.at === 'landed' && got.hand === null && /checks>confirm/u.test(landed.path) && !gone.green && got.why === 'pr-closed' && /person$/u.test(gone.path)
    ? { ok: true } : { ok: false, reason: 'the walk took a landed PR for a closed one', diff: JSON.stringify(got) };
} }];
