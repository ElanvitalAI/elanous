import assert from 'node:assert/strict';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerSecretLeaseCommands } from '../../../cli/secret-lease-cli.js';
import { registerSecretOauthLeaseCommands } from '../../../cli/secret-oauth-lease-cli.js';
import { CODEX_LEASE_OWNER_REFRESH_BELOW_MS, CODEX_LEASE_REMOTE_DIR, type CodexLeaseDeps } from '../../../secret/codex-lease.js';
import { assertCodexLeaseUsable, CodexLeaseExpiredError, CodexLeaseRevokedError } from '../../../secret/codex-lease-guard.js';
import { secretLeaseStorePath } from '../../../secret/lease-store.js';
import { installRemoteCodexCliMirror } from '../../../task-agent/parent-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HQ-VAULT-OAUTH-MIRROR-LEASE',
  title: 'Owner refresh, access-only issuance, expiry and revocation through the CLI',
  async run(ctx) {
    // Mission TMPDIR can be inside the protected owner tree, which rejects lease targets.
    const root = mkdtempSync(join('/tmp', 'sim-vault-oauth-'));
    const seatState = process.env.ELANOUS_SEAT_STATE;
    try {
      // A rented server receives no login. Who is rented is asked of this universe's own list, never of the real one.
      const spots = join(root, 'seat', 'RES', 'graph-state', 'spot-workers');
      mkdirSync(spots, { recursive: true });
      writeFileSync(join(spots, 'fleet.json'), JSON.stringify({ workers: [{ host: `sim-mirror-${ctx.seed}`, market: 'on-demand' }] }));
      process.env.ELANOUS_SEAT_STATE = join(root, 'seat');
      const owner = join(root, 'owner');
      const target = join(root, 'target');
      const host = `sim-mirror-${ctx.seed}`;
      const remoteHome = join(root, 'remote');
      const remoteFile = join(remoteHome, CODEX_LEASE_REMOTE_DIR, 'auth.json');
      const wire: string[] = [];
      const ownerStore = join(owner, 'auth.json');
      const file = join(target, 'auth.json');
      const account = `sim-${ctx.seed}`;
      const refreshToken = `synthetic-refresh-${ctx.seed}`;
      const accessToken = `synthetic-access-${ctx.seed}`;
      let now = Date.now();
      let refreshes = 0;
      let sequence = 0;
      mkdirSync(owner);
      mkdirSync(remoteHome);
      const writeSource = (access: string, expiresAt: number) => writeFileSync(ownerStore, JSON.stringify({
        providers: { [`openai-codex:${account}`]: { tokens: { accessToken: access, refreshToken, expiresAt } } },
      }), { mode: 0o600 });
      writeSource('old-access', now + CODEX_LEASE_OWNER_REFRESH_BELOW_MS / 2);
      const deps: CodexLeaseDeps = {
        now: () => now,
        ownerHost: () => 'synthetic-owner',
        isOwnerHost: () => true,
        ownerStorePath: () => ownerStore,
        stateRoot: () => owner,
        allowedRoots: () => [root],
        allowedHosts: () => [host],
        refreshOwnerAccount: async (name) => {
          assert.equal(name, account);
          refreshes++;
          writeSource(accessToken, now + CODEX_LEASE_OWNER_REFRESH_BELOW_MS * 2);
        },
        ssh: (targetHost, command, timeout, input) => {
          assert.equal(targetHost, host);
          if (input) wire.push(input);
          const result = spawnSync('sh', ['-c', command], {
            input, timeout, encoding: 'utf8', env: { ...process.env, HOME: remoteHome },
          });
          return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
        },
        newLeaseId: () => `lease-synthetic-${ctx.seed}-${++sequence}`,
      };
      const stdout: string[] = [];
      const stderr: string[] = [];
      const exits: number[] = [];
      const io = { leaseDeps: async () => deps, out: (line: string) => stdout.push(line), err: (line: string) => stderr.push(line) };
      const run = (...args: string[]) => {
        const program = new Command().exitOverride();
        const secret = program.command('secret');
        registerSecretLeaseCommands(secret, {
          codexLeaseDeps: io, setExitCode: (code) => exits.push(code),
          output: { log: io.out, error: io.err }, configDir: () => owner,
        });
        registerSecretOauthLeaseCommands(secret, io);
        return program.parseAsync(['secret', ...args], { from: 'user' });
      };
      await run('lease', 'codex', '--to', target, '--account', account, '--json');
      assert.equal(exits.at(-1), 0, 'canonical Codex lease must reach the OAuth handler');
      assert.equal(refreshes, 1);
      const receipt = JSON.parse(stdout.at(-1)!);
      const readEntry = () => JSON.parse(readFileSync(file, 'utf8')).providers['openai-codex'];
      const entry = readEntry();
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.equal(entry.tokens.accessToken, accessToken);
      assert.equal(entry.tokens.refreshToken, '');
      assert.equal(entry.tokens.refresh_token, '');
      assert.equal(entry.tokens.expiresAt, receipt.expiresAt);
      assert.ok(receipt.expiresAt < now + CODEX_LEASE_OWNER_REFRESH_BELOW_MS * 2);
      assertCodexLeaseUsable(entry, { now });
      now = receipt.expiresAt;
      assert.throws(() => assertCodexLeaseUsable(entry, { now }), CodexLeaseExpiredError);
      await run('oauth-lease', 'revoke', receipt.leaseId);
      assert.throws(() => assertCodexLeaseUsable(readEntry(), { now }), CodexLeaseRevokedError);
      await run('lease', 'codex', '--to', target, '--account', account, '--renew');
      assert.equal(exits.at(-1), 1, 'scheduled renewal must honor the tombstone');
      assert.equal(readEntry().tokens.accessToken, '');

      await run('lease', 'codex', '--to', host, '--account', account, '--json');
      assert.equal(exits.at(-1), 0);
      const remoteReceipt = JSON.parse(stdout.at(-1)!);
      assert.equal(statSync(remoteFile).mode & 0o777, 0o400, 'a program on the mirror cannot write its login back');
      await run('oauth-lease', 'revoke', remoteReceipt.leaseId);
      const snapshotTokens = { accessToken: 'old-mirror', refreshToken: '', refresh_token: '' };
      installRemoteCodexCliMirror({ host, cwd: remoteHome }, [{
        account: 'default',
        elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': { tokens: snapshotTokens } } }),
        codexAuth: JSON.stringify({ auth_mode: 'chatgpt', tokens: { ...snapshotTokens, access_token: snapshotTokens.accessToken } }),
      }], deps.ssh);
      const remoteEntry = JSON.parse(readFileSync(remoteFile, 'utf8')).providers['openai-codex'];
      assert.throws(() => assertCodexLeaseUsable(remoteEntry, { now }), CodexLeaseRevokedError);

      await run('lease', 'unregistered-sim-item', '--to', target, '--json');
      assert.equal(exits.at(-1), 1);
      assert.equal(JSON.parse(stdout.at(-1)!)[0].reason, 'unknown-item');
      for (const value of [readFileSync(file, 'utf8'), readFileSync(secretLeaseStorePath(owner), 'utf8'), ...wire, ...stdout, ...stderr]) {
        assert.ok(!value.includes(refreshToken), 'refresh canary escaped the owner store');
      }

      const graph = readGraphFile(fileURLToPath(new URL('../../../../graphs/ops/codex-mirror-ops.yaml', import.meta.url)));
      const commands = new Map<string, string>(graph.nodes.map(
        (node: { node_id: string; input?: { run?: string } }) => [node.node_id, node.input?.run ?? ''],
      ));
      assert.match(commands.get('push') ?? '',
        /eln secret lease codex --to "\$h" --renew/);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      if (seatState === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = seatState;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
