import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grantDbPath, registerGrantCommands } from '../kit/compute-grant/cli.js';
import { ClassBundles, classCreditSpecs } from '../kit/compute-grant/class-bundle.js';
import { loadGrantPolicy } from '../kit/compute-grant/policy.js';
import { GrantStore } from '../kit/compute-grant/store.js';
import { SECRETS_VERSION } from '../nexus/config/types.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-grant-issue-code-no-stdout-proof.js';
import { simCli } from '../ux-sim/in-process-cli.js';

test('grant class accepts the bundle provider list', () => {
  const program = new Command();
  registerGrantCommands(program);
  const command = program.commands.find((entry) => entry.name() === 'grant')!
    .commands.find((entry) => entry.name() === 'class')!;
  expect(command.options.map((option) => option.long)).toContain('--with');
});

test('the class CLI issues one code backed by all three grants', async () => {
  const root = mkdtempSync(join(tmpdir(), 'class-bundle-cli-'));
  try {
    const policy = loadGrantPolicy();
    const providers = 'meshy=0.60,runpod'; // meshy its own share · runpod at the class share (--per-seat-limit 1)
    const spec = policy.llmKeys.openrouter!;
    const refs = [spec.managementSecret, ...classCreditSpecs(providers, policy).map((credit) => credit.secretRef)];
    writeFileSync(join(root, 'secrets.json'), JSON.stringify({
      version: SECRETS_VERSION, secrets: Object.fromEntries(refs.map((ref) => [ref, 'synthetic-test-key'])),
    }), { mode: 0o600 });
    const result = await simCli(['--config-dir', root, 'grant', 'class', '--with', providers,
      '--workspace', 'default', '--code-out', join(root, 'class-code'), '--seats', '1', '--per-seat-limit', '1', '--valid-until', '2099-01-04'], {
      mode: 'spawn', configRoot: root, stateRoot: root, allowPaths: [['grant', 'class']], env: { HOME: root },
    });
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
    const path = join(root, 'class-code');
    const [code, link] = readFileSync(path, 'utf8').trim().split('\n');
    expect(code).toBeTruthy();
    expect(link).toContain(code!);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(result.stdout + result.stderr).not.toContain(code!);
    expect(result.stdout).toContain(path);
    const store = new GrantStore(grantDbPath(root));
    try {
      expect(store.grants()).toHaveLength(3);
      const members = new ClassBundles(store).members(code!);
      expect(members.map((member) => member.provider)).toEqual(['meshy', 'runpod']);
      expect(members.map((member) => store.grant(member.grant_id)!.per_seat_micros)).toEqual([600_000, 1_000_000]);
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('class and share keep codes private unless printing is requested', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grant-issue-sim-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as any);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
