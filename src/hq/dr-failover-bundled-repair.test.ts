import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';

const root = resolve(import.meta.dir, '../..');

test.each(['missing', 'malformed'])('bundled door policy %s reports through a separate process', (kind) => {
  const home = mkdtempSync(join(tmpdir(), 'dr-bundle-'));
  const copy = join(home, 'repo'); mkdirSync(join(copy, 'src'), { recursive: true }); mkdirSync(join(copy, 'graphs/policies'), { recursive: true });
  for (const name of readdirSync(join(root, 'src'))) {
    if (name === 'hq') cpSync(join(root, 'src', name), join(copy, 'src', name), { recursive: true });
    else symlinkSync(join(root, 'src', name), join(copy, 'src', name));
  }
  for (const name of readdirSync(join(root, 'graphs'))) if (name !== 'policies') symlinkSync(join(root, 'graphs', name), join(copy, 'graphs', name));
  for (const name of readdirSync(join(root, 'graphs/policies'))) if (name !== 'hq-dr-failover-door.yaml') symlinkSync(join(root, 'graphs/policies', name), join(copy, 'graphs/policies', name));
  symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'));
  if (kind === 'malformed') writeFileSync(join(copy, 'graphs/policies/hq-dr-failover-door.yaml'), 'broken: [yaml\n');
  const policy = parse(readFileSync(join(root, 'graphs/policies/hq-dr-ladder.yaml'), 'utf8'));
  policy.paths.state_dir = join(home, 'ledger');
  const ladder = join(home, 'ladder.yaml'); writeFileSync(ladder, stringify(policy));
  const env = { ...process.env, HOME: home, ELANOUS_STATE_DIR: join(home, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  const result = Bun.spawnSync(['bun', join(copy, 'src/hq/dr-failover-door.ts'), 'liveness', '--policy', ladder, '--json', '--no-send'], { cwd: copy, env, stdout: 'pipe', stderr: 'pipe' });
  const ledger = join(home, 'ledger/liveness.jsonl');
  const observed = `rc=${result.exitCode}, ledger=${existsSync(ledger)}, stdout=${result.stdout.toString().trim()}, stderr=${result.stderr.toString().trim().slice(0, 250)}`;
  expect(result.exitCode === 1 && existsSync(ledger), `bundled ${kind} policy expected rc=1 and one ledger row, observed ${observed}`).toBe(true);
  expect(JSON.parse(result.stdout.toString()).unmeasured).toHaveLength(9);
  expect(readFileSync(ledger, 'utf8').trim().split('\n')).toHaveLength(1);
  const fake = Bun.spawnSync(['bun', join(copy, 'src/hq/dr-failover-door.test-fixture.ts'), 'liveness', '--policy', ladder, '--json'], { cwd: copy, env: { ...env, DOOR_HOME: home }, stdout: 'pipe', stderr: 'pipe' });
  expect(fake.exitCode, `bundled ${kind} expected fake control host rc=1, observed ${fake.exitCode}: ${fake.stderr.toString()}`).toBe(1);
  const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(rows).toHaveLength(2);
  expect(rows[1].unmeasured).toHaveLength(9);
  expect(rows[1].card).toEqual({ sent: true });
  const apply = Bun.spawnSync(['bun', join(copy, 'src/hq/dr-failover-door.test-fixture.ts'), 'start', '--apply', '--policy', ladder], { cwd: copy, env: { ...env, DOOR_HOME: home, DR_FAILOVER_CONFIRM: 'TRANSFER' }, stdout: 'pipe', stderr: 'pipe' });
  expect(apply.exitCode, `bundled ${kind} apply expected fail-closed rc=3, observed ${apply.exitCode}`).toBe(3);
  expect(existsSync(join(home, 'calls.jsonl'))).toBe(false);
});
