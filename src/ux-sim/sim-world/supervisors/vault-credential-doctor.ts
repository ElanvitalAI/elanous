// VAULT-CREDENTIAL-DOCTOR — eln secret status --json reports batch credential status with zero canary values
import { Command } from 'commander';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerSecretCommands } from '../../../cli/secret-cli.js';
import { getElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { vaultEnvelopePath } from '../../../nexus/config/secrets/vault/store.js';
import { STATIC_LEASE_LEDGER_DIR, STATIC_LEASE_RECORD_FORMAT } from '../../../secret/static-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CANARY_VALID = 'CANARY-VAULT-VALID-SECRET-9f3a';
const CANARY_EXPIRING = 'CANARY-VAULT-EXPIRING-SECRET-7c1b';
const CANARY_EXTERNAL = 'CANARY-VAULT-EXTERNAL-SECRET-4e8d';
const DAY_MS = 86_400_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VAULT-CREDENTIAL-DOCTOR',
    title: 'eln secret status --json reports batch credential status with zero canary values',
    async run(ctx) {
      const home = join(ctx.universeRoot, 'home');
      const configDir = join(ctx.universeRoot, 'config');
      const vaultDir = join(configDir, 'vault');
      const cacheDir = join(home, '.cache');
      const ledgerDir = join(configDir, STATIC_LEASE_LEDGER_DIR);

      mkdirSync(join(vaultDir, 'items'), { recursive: true, mode: 0o700 });
      mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      mkdirSync(ledgerDir, { recursive: true, mode: 0o700 });

      const nowMs = Date.now();
      const createdAt = new Date(nowMs - 10 * DAY_MS).toISOString();
      const validExpiry = new Date(nowMs + 30 * DAY_MS).toISOString();
      const expiringExpiry = new Date(nowMs + 2 * DAY_MS).toISOString();

      writeFileSync(join(vaultDir, 'index.json'), JSON.stringify({
        version: 1,
        items: [
          {
            id: 'cred:alpha.api_key',
            kind: 'static',
            provider: 'alpha',
            ownerHost: 'mshq',
            allowedHosts: ['msb1'],
            expiresAt: validExpiry,
            createdAt,
            updatedAt: createdAt,
            generation: 1,
          },
          {
            id: 'cred:beta.api_key',
            kind: 'static',
            provider: 'beta',
            ownerHost: 'mshq',
            allowedHosts: [],
            expiresAt: expiringExpiry,
            createdAt,
            updatedAt: createdAt,
            generation: 1,
          },
          {
            id: 'cred:gamma.api_key',
            kind: 'static',
            provider: 'gamma',
            ownerHost: 'mshq',
            allowedHosts: ['msb3'],
            createdAt,
            updatedAt: createdAt,
            generation: 1,
          },
        ],
      }, null, 2));

      // Write synthetic sealed envelopes containing canary secrets (must never be read or leaked).
      writeFileSync(vaultEnvelopePath(vaultDir, 'cred:alpha.api_key'), JSON.stringify({ ciphertext: CANARY_VALID }));
      writeFileSync(vaultEnvelopePath(vaultDir, 'cred:beta.api_key'), JSON.stringify({ ciphertext: CANARY_EXPIRING }));
      // cred:gamma.api_key intentionally has no envelope file on disk (missing).

      // Write external plaintext cache file with canary secret and active static lease.
      writeFileSync(join(cacheDir, 'beta_api_key'), CANARY_EXTERNAL);
      writeFileSync(join(ledgerDir, 'lease-alpha-1.json'), JSON.stringify({
        format: STATIC_LEASE_RECORD_FORMAT,
        leaseId: 'lease-alpha-1',
        kind: 'static',
        id: 'cred:alpha.api_key',
        envName: 'ALPHA_API_KEY',
        cacheName: 'alpha_api_key',
        target: 'msb2',
        targetType: 'host',
        issuedAt: createdAt,
        expiresAt: validExpiry,
        fingerprint8: 'deadbeef',
      }));

      const prevHome = process.env.HOME;
      const prevConfigDir = getElanousConfigDir();
      const prevLog = console.log;
      const prevError = console.error;
      const prevExitCode = process.exitCode;

      const stdout: string[] = [];
      const stderr: string[] = [];
      process.env.HOME = home;
      setElanousConfigDir(configDir);
      console.log = (...args: unknown[]) => { stdout.push(args.map(String).join(' ')); };
      console.error = (...args: unknown[]) => { stderr.push(args.map(String).join(' ')); };
      process.exitCode = undefined;

      let exitCode: number | string | undefined;
      try {
        const program = new Command().exitOverride();
        registerSecretCommands(program);
        await program.parseAsync(['node', 'eln', 'secret', 'status', '--json']);
        exitCode = process.exitCode;
      } catch (err) {
        return simWorldFailure('command threw', err instanceof Error ? err.message : String(err));
      } finally {
        process.env.HOME = prevHome;
        setElanousConfigDir(prevConfigDir);
        console.log = prevLog;
        console.error = prevError;
        process.exitCode = prevExitCode;
      }

      const rawOutput = [...stdout, ...stderr].join('\n');
      ctx.recorder.event('secret.status', { exitCode: exitCode ?? 0, bytes: rawOutput.length });

      const errors: string[] = [];
      const check = (part: string, what: string, expected: unknown, observed: unknown) => {
        if (expected !== observed) errors.push(`${part} ${what}: expected ${String(expected)}, observed ${String(observed)}`);
      };

      check('C1', 'exitCode', 0, exitCode);

      let parsed: {
        items?: Array<{ name: string; status: string; expiry: string | null; users: string[] }>;
        summary?: { total: number; valid: number; expiring: number; expired: number; missing: number };
      };
      try {
        parsed = JSON.parse(stdout.join('\n')) as typeof parsed;
      } catch {
        return simWorldFailure('invalid JSON output', rawOutput);
      }

      check('C1', 'summary.total', 3, parsed.summary?.total);
      check('U1', 'summary.valid', 1, parsed.summary?.valid);
      check('U1', 'summary.expiring', 1, parsed.summary?.expiring);
      check('U1', 'summary.missing', 1, parsed.summary?.missing);

      const byName = new Map((parsed.items ?? []).map((item) => [item.name, item]));
      const alpha = byName.get('cred:alpha.api_key');
      const beta = byName.get('cred:beta.api_key');
      const gamma = byName.get('cred:gamma.api_key');

      check('C1', 'alpha.status', 'valid', alpha?.status);
      check('C1', 'alpha.expiry', validExpiry, alpha?.expiry);
      check('C1', 'alpha.users', 'msb1,msb2,mshq', alpha?.users.join(','));

      check('C1', 'beta.status', 'expiring', beta?.status);
      check('C1', 'beta.expiry', expiringExpiry, beta?.expiry);
      check('C1', 'beta.users', 'mshq,~/.cache/beta_api_key', beta?.users.join(','));

      check('C1', 'gamma.status', 'missing', gamma?.status);
      check('C1', 'gamma.expiry', null, gamma?.expiry);
      check('C1', 'gamma.users', 'msb3,mshq', gamma?.users.join(','));

      check('E1', 'canary valid absent', false, rawOutput.includes(CANARY_VALID));
      check('E1', 'canary expiring absent', false, rawOutput.includes(CANARY_EXPIRING));
      check('E1', 'canary external absent', false, rawOutput.includes(CANARY_EXTERNAL));

      ctx.recorder.event('simkit.metric', { tasks: 1, completed: errors.length === 0 ? 1 : 0, hints: 0, calls: 1 });
      if (errors.length) return simWorldFailure('secret status mismatch', errors.join('\u2028'));
      return { ok: true };
    },
  },
];
