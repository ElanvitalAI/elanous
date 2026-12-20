import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { grantDbPath } from './cli.js';
import { loadGrantPolicy, parseGrantPolicy } from './policy.js';
import { GrantStore } from './store.js';

test('class default follows the policy declaration', () => {
  expect(parseGrantPolicy({ class_default_provider: 'alternate' }).classDefaultProvider).toBe('alternate');
  expect(loadGrantPolicy().classDefaultProvider).toBe('openrouter-relay');
});

// supervisors/GRANT-CLASS-DEFAULT-RELAY — real command, isolated vault and store, no redemption or provider calls.
test('grant class issues relay seats by default and requires consent for direct-key bundles', async () => {
  const policy = loadGrantPolicy();
  const direct = ['--provider', 'openrouter', '--with', 'meshy'];
  for (const args of [[], direct, [...direct, '--allow-direct-key']]) {
    const root = mkdtempSync(join(tmpdir(), 'grant-class-'));
    try {
      writeFileSync(join(root, 'secrets.json'), JSON.stringify({ version: 1, secrets: {
        OPENROUTER_PROVISIONING_KEY: 'fixture', MESHY_CLASS_API_KEY: 'fixture',
      } }), { mode: 0o600 });
      const r = await simCli(['--config-dir', root, 'grant', 'class', '--workspace', 'default',
        '--seats', '1', '--per-seat-limit', '1', '--valid-until', '2099-01-01', '--json', ...args],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['grant', 'class']], env: { HOME: root } });
      if (args.length) expect(r.stderr).toMatch(/image\/3D.*not relayed.*no output clamp.*--allow-direct-key/);
      if (args === direct) {
        expect(r.exitCode).toBe(1);
        expect(existsSync(grantDbPath(root))).toBe(false);
        continue;
      }
      expect(r.exitCode, r.stderr).toBe(0);
      const store = new GrantStore(grantDbPath(root));
      try {
        const grant = store.grant(JSON.parse(r.stdout).grant)!;
        expect(grant.provider).toBe(args.length ? 'openrouter' : policy.classDefaultProvider!);
        expect(policy.llmKeys[grant.provider]!.delivery).toBe(args.length ? 'key' : 'relay');
      } finally { store.close(); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 180_000); // three spawned commands, same per-command allowance as class-workspace-required.test.ts
