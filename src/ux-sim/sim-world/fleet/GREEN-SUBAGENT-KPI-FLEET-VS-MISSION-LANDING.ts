import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
const now = Date.parse('2026-12-24T12:00:00Z');
type Landing = { at: number; pr: number; origin?: 'capsule' | 'mission'; body?: string };

export async function observe(root: string, name: string, landings: Landing[]) {
  const repo = join(root, name, 'repo'), state = join(root, name, 'state');
  mkdirSync(repo, { recursive: true });
  const git = (args: string[], at?: number) => execFileSync('git', ['-C', repo, '-c', 'user.name=Scene', '-c', 'user.email=scene@example.invalid', ...args], { stdio: 'pipe', env: { ...process.env, ...(at === undefined ? {} : { GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() }) } });
  git(['init', '-q']);
  for (const l of [...landings].sort((a, b) => a.at - b.at)) git(['commit', '--allow-empty', '-qm', `land (#${l.pr})`], l.at);
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const ledger = join(state, 'loop-agents/fleet-conductor'); mkdirSync(ledger, { recursive: true });
  const batches = Object.fromEntries(landings.filter(l => l.origin).map(l => [String(l.pr), { executionPath: l.origin, produced: { goal: `pr:${l.pr}` }, outcomes: [{ goal: 'goal', class: 'pr', body: l.body ?? 'pilot' }] }]));
  writeFileSync(join(ledger, 'ledger.json'), JSON.stringify({ batches }));
  const oldGit = process.env.ELANOUS_FED_GIT_DIR, oldState = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  try {
    process.env.ELANOUS_FED_GIT_DIR = repo; process.env.ELANOUS_STATE_DIR = state; process.env.ELANOUS_STATE_DIR_SOURCE = 'parent'; resetEffectiveInstanceRoot();
    let output = ''; const code = await runFedKpiCli({ window: '1h', json: true }, { now: () => new Date(now), observeIdle: async () => null, print: s => { output = s; } });
    assert.equal(code, 0, `${name}: CLI exit`);
    return JSON.parse(output).fleetLandings;
  } finally {
    if (oldGit === undefined) delete process.env.ELANOUS_FED_GIT_DIR; else process.env.ELANOUS_FED_GIT_DIR = oldGit;
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    resetEffectiveInstanceRoot();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-SUBAGENT-KPI-FLEET-VS-MISSION-LANDING', title: 'Fleet and hand-mission landing KPI through the live command', async run(ctx) {
  try {
    const fleet: Landing[] = [{ at: now - 1800000, pr: 101, origin: 'capsule', body: 'pilot' }];
    const mission: Landing[] = [{ at: now - 1800000, pr: 102, origin: 'mission' }];
    const hFleet = await observe(ctx.universeRoot, 'hourly-fleet', fleet);
    assert.deepEqual(hFleet.hourly.byBody.pilot, { landed: 1, perHour: 1 }, 'C1.1 hourly fleet body');
    const hMission = await observe(ctx.universeRoot, 'hourly-mission', mission);
    assert.deepEqual(hMission.hourly.handMission, { landed: 1, perHour: 1 }, 'C1.2 hourly hand mission');
    const dFleet = await observe(ctx.universeRoot, 'daily-fleet', fleet);
    assert.deepEqual(dFleet.daily.byBody.pilot, { landed: 1, perHour: 1 / 24 }, 'C1.3 daily fleet body');
    const dMission = await observe(ctx.universeRoot, 'daily-mission', mission);
    assert.deepEqual(dMission.daily.handMission, { landed: 1, perHour: 1 / 24 }, 'C1.4 daily hand mission');
    const missing = await observe(ctx.universeRoot, 'missing', [{ at: now - 1800000, pr: 103 }]);
    assert.equal(missing.hourly.unattributed.landed, 1, 'E1.5 missing provenance');
    const hourly = await observe(ctx.universeRoot, 'hourly-boundary', [{ at: now - HOUR, pr: 104, origin: 'capsule' }, { at: now, pr: 105, origin: 'capsule' }]);
    assert.equal(hourly.hourly.fleet.landed, 1, 'E2.6 hourly start included end excluded');
    const daily = await observe(ctx.universeRoot, 'daily-boundary', [{ at: now - 24 * HOUR, pr: 106, origin: 'capsule' }, { at: now, pr: 107, origin: 'capsule' }]);
    assert.equal(daily.daily.fleet.landed, 1, 'E2.7 daily start included end excluded');
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'landing KPI promise', diff: String(error instanceof Error ? error.stack : error).slice(0, 2000) }; }
} }];
