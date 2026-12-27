import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';

const root = resolve(import.meta.dir, '../..');
function setup() {
  const home = mkdtempSync(join(tmpdir(), "dr repair ' "));
  const config = join(home, "config ' dir"); mkdirSync(config);
  const p = parse(readFileSync(join(root, 'graphs/policies/hq-dr-ladder.yaml'), 'utf8'));
  p.paths.state_dir = join(home, 'state');
  const policy = join(home, "ladder ' policy.yaml"); writeFileSync(policy, stringify(p));
  const door = join(home, "broken ' door.yaml"); writeFileSync(door, 'not: [yaml');
  const env = { ...process.env, HOME: home, ELANOUS_STATE_DIR: join(home, 'elanous'), ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  return { home, config, p, policy, door, env };
}
function run(args: string[], env: NodeJS.ProcessEnv) {
  return Bun.spawnSync(['bun', ...args], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
}

test('legacy policy starts the shipped ladder and liveness; explicit invalid ledger stays invalid', () => {
  const w = setup(); delete w.p.paths.liveness_ledger; writeFileSync(w.policy, stringify(w.p));
  const scene = join(w.home, 'scene.json'); writeFileSync(scene, JSON.stringify({ holder: 'hq-a', standby: 'sb-b', ticks: [{ at_min: 0, hq: 'up', standby: 'up' }] }));
  const ladder = run(['src/hq/dr-ladder.ts', '--policy', w.policy, '--synthetic', scene, '--sim-root', join(w.home, 'sim'), '--walker', '--no-send'], w.env);
  expect(ladder.exitCode, `legacy ladder expected rc 0, observed ${ladder.exitCode}: ${ladder.stderr.toString()}`).toBe(0);
  const live = run(['src/hq/dr-failover-door.ts', 'liveness', '--policy', w.policy, '--door-policy', w.door, '--json', '--no-send'], w.env);
  expect(live.exitCode, `legacy liveness expected rc 1 with a ledger row, observed rc ${live.exitCode}: ${live.stderr.toString()}`).toBe(1);
  expect(JSON.parse(readFileSync(join(w.home, 'state/liveness.jsonl'), 'utf8')).unmeasured).toHaveLength(9);
  w.p.paths.liveness_ledger = ''; writeFileSync(w.policy, stringify(w.p));
  const invalid = run(['src/hq/dr-ladder.ts', '--policy', w.policy, '--synthetic', scene, '--no-send'], w.env);
  expect(invalid.exitCode).toBe(1); expect(invalid.stderr.toString()).toContain('paths.liveness_ledger');
});

test('liveness ledger command replays all custom argv including quoted paths', () => {
  const w = setup();
  const args = ['src/hq/dr-failover-door.ts', 'liveness', '--config-dir', w.config, '--policy', w.policy, '--door-policy', w.door, '--json', '--no-send'];
  const first = run(args, w.env); expect(first.exitCode).toBe(1);
  const row = JSON.parse(first.stdout.toString());
  const rerun = Bun.spawnSync(['sh', '-c', row.command], { cwd: root, env: w.env, stdout: 'pipe', stderr: 'pipe' });
  expect(rerun.exitCode, `custom-input rerun expected rc 1 and the same nine unmeasured rings, observed rc ${rerun.exitCode}: ${rerun.stderr.toString()}`).toBe(1);
  const again = JSON.parse(rerun.stdout.toString());
  expect(again.unmeasured, `custom-input rerun expected ${JSON.stringify(row.unmeasured)}, observed ${JSON.stringify(again.unmeasured)}`).toEqual(row.unmeasured);
  expect(readFileSync(join(w.home, 'state/liveness.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
});
