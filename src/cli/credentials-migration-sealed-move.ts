import { createHash, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import { readRegisteredSecretMoveTarget } from '../nexus/config/secrets/transfer.js';
import { createVaultStore, type VaultStore } from '../nexus/config/secrets/vault/store.js';
import { getSecretAsync, listSecretIdsAsync, selectBackendFromConfig } from '../nexus/config/secrets/index.js';
import { assertDistinctMigrationStaticIds, isExportableMigrationStaticId } from './credentials-migration-bundle.js';
import { writeBundleNoReplace } from './credentials-migration-cli.js';
import { defaultFileSealedBackend } from './credentials-migration-sealed-file-backend.js';
import { importSealedStaticMigration, SealedImportOutcomeError, sealedMoveSlots, sealStaticMigration, type AtomicSealedStaticBackend } from './credentials-migration-sealed.js';

const MAX_BUNDLE_BYTES = 1024 * 1024;
const fingerprintPattern = /^[a-f0-9]{64}$/;

export interface SealedMoveCliDeps {
  initializeBackend?: () => void;
  hqVault?: () => Pick<VaultStore, 'list' | 'getValue' | 'touch'>;
  listSecrets?: () => Promise<string[]>;
  getSecret?: (id: string) => Promise<string | undefined>;
  readPublicKey?: (path: string) => Uint8Array;
  readPrivateKey?: (path: string) => Uint8Array;
  readBundle?: (path: string) => string;
  writeBundle?: (path: string, contents: string) => void;
  confirm?: (prompt: string) => Promise<string>;
  isInteractive?: () => boolean;
  backend?: () => AtomicSealedStaticBackend | undefined;
  output?: { log: (line: string) => void; error: (line: string) => void };
  setExitCode?: (code: number) => void;
}

function refuse(): never { throw new Error('SEALED_MOVE_REFUSED'); }

function readBounded(path: string, maxBytes: number, privateFile: boolean): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes || stat.size === 0
      || (privateFile && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))) refuse();
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

function decodeKey(path: string, privateFile: boolean): Uint8Array {
  const encoded = readBounded(path, 256, privateFile).trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) refuse();
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) refuse();
  return key;
}

function sha256(value: string | Uint8Array): string { return createHash('sha256').update(value).digest('hex'); }

function equalFingerprint(left: string, right: string): boolean {
  return fingerprintPattern.test(left) && fingerprintPattern.test(right)
    && timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

async function confirmTyped(value: string, prompt: string, ask: (prompt: string) => Promise<string>): Promise<void> {
  if ((await ask(prompt)).trim() !== value) refuse();
}

async function askTerminal(prompt: string): Promise<string> {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  try { return await input.question(prompt); } finally { input.close(); }
}

interface MoveOptions {
  /** Exact source IDs to seal. Omission selects catalog and transferable typed slots. */
  only?: string[];
  fromHq?: boolean;
  to: string;
  out?: string;
  in?: string;
  publicKey?: string;
  privateKey?: string;
  fingerprint?: string;
  keyVersion?: string;
  approveSha256?: string;
}

/** Registers the explicit, untrusted local machine move surface with narrow file-store apply. */
export function registerSealedMoveCommand(secret: Command, deps: SealedMoveCliDeps = {}): Command {
  const io = deps.output ?? console;
  const exit = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const initialize = deps.initializeBackend ?? selectBackendFromConfig;
  const list = deps.listSecrets ?? listSecretIdsAsync;
  const get = deps.getSecret ?? getSecretAsync;
  const ask = deps.confirm ?? askTerminal;
  const interactive = deps.isInteractive ?? (() => process.stdin.isTTY === true && process.stderr.isTTY === true);
  const readPublicKey = deps.readPublicKey ?? ((path: string) => decodeKey(path, false));
  const readPrivateKey = deps.readPrivateKey ?? ((path: string) => decodeKey(path, true));
  const readBundle = deps.readBundle ?? ((path: string) => readBounded(path, MAX_BUNDLE_BYTES, true));
  const writeBundle = deps.writeBundle ?? writeBundleNoReplace;
  const move = secret.command('move').description('Manually approve a sealed static-key move using secret-move-targets.yaml in the config directory.');
  move.addHelpText('after', '\nRegistered pins use machines.<machine-id>.publicKey (base64 raw 32 bytes) and machines.<machine-id>.keyVersion (positive integer). Install the owner-controlled YAML through a trusted channel on both machines.');
  move.error = (_message, options) => secret.error('secret move failed', options);
  move.requiredOption('--to <machine-id>')
    .option('--out <private-file>', 'Seal to a new private file')
    .option('--only <id...>', 'Seal only these exact source secret IDs (export only)')
    .option('--from-hq', 'Read from the HQ vault and enforce its host allowlist (requires --only)')
    .option('--in <private-file>', 'Import a sealed private file')
    .option('--public-key <file>', 'Manual pin for an unregistered target (base64 raw 32 bytes)')
    .option('--fingerprint <sha256>', 'Out-of-band SHA256 for a manual pin')
    .option('--key-version <integer>', 'Key version for a manual pin')
    .option('--private-key <file>', 'Receiver private key for import (0600)')
    .option('--approve-sha256 <sha256>', 'Out-of-band envelope digest for import')
    .allowExcessArguments(false)
    .action(async (options: MoveOptions) => {
      try {
        if (!interactive() || Boolean(options.out) === Boolean(options.in)
          || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(options.to)) refuse();
        const registered = readRegisteredSecretMoveTarget(options.to);
        const manual = options.publicKey !== undefined || options.fingerprint !== undefined || options.keyVersion !== undefined;
        if (registered ? manual : !manual) refuse();
        let publicKey: Uint8Array;
        let keyVersion: number;
        let fingerprint: string;
        if (registered) {
          ({ publicKey, keyVersion } = registered);
          fingerprint = sha256(publicKey);
        } else {
          if (!options.publicKey || !options.fingerprint || !/^[1-9][0-9]*$/.test(options.keyVersion ?? '')) refuse();
          keyVersion = Number(options.keyVersion);
          if (!Number.isSafeInteger(keyVersion)) refuse();
          publicKey = readPublicKey(options.publicKey);
          fingerprint = options.fingerprint;
          if (!equalFingerprint(sha256(publicKey), fingerprint)) refuse();
        }
        if (options.out) {
          if (options.privateKey || options.approveSha256) refuse();
          if (options.fromHq && !options.only) refuse();
          const vault = options.fromHq ? (deps.hqVault ?? createVaultStore)() : undefined;
          if (!vault) initialize();
          const ids = options.only ?? (await list()).filter((id) => (id.startsWith('cred:') || isExportableMigrationStaticId(id)) && sealedMoveSlots(id));
          if (ids.length === 0 || ids.length > 128) refuse();
          assertDistinctMigrationStaticIds(ids, sealedMoveSlots);
          const selection = options.only ? ids.join(', ') : `${ids.length} static slots`;
          await confirmTyped(options.to, `manual-untrusted export · target ${options.to} · fingerprint ${fingerprint} · ${selection}. Type machine ID: `, ask);
          const authorizedGenerations = () => {
            const items = vault?.list() ?? [];
            return ids.map((id) => {
              const item = items.find((entry) => entry.id === id);
              if (!item || item.kind !== 'static' || !item.allowedHosts.includes(options.to)
                || (item.expiresAt && Date.parse(item.expiresAt) <= Date.now())) refuse();
              return item.generation;
            });
          };
          const generations = vault ? authorizedGenerations() : undefined;
          const staticSecrets: Record<string, string> = {};
          for (const [index, id] of ids.entries()) {
            const value = vault ? await vault.getValue(id) : await get(id);
            if (vault) {
              const used = await vault.touch(id);
              if (used.generation !== generations?.[index] || !used.allowedHosts.includes(options.to)
                || (used.expiresAt && Date.parse(used.expiresAt) <= Date.now())) refuse();
            }
            if (value === undefined) refuse();
            staticSecrets[id] = value;
          }
          const serialized = await sealStaticMigration({ targetMachine: options.to, targetKeyVersion: keyVersion,
            targetPublicKey: publicKey, pinnedFingerprint: fingerprint, staticSecrets });
          if (generations && authorizedGenerations().some((generation, i) => generation !== generations[i])) refuse();
          writeBundle(options.out, serialized);
          io.log(`sealed export written · static=${ids.length} · envelopeSha256=${sha256(serialized)} · manual-untrusted source; no source deletion`);
        } else {
          if (options.fromHq || options.only || !options.privateKey || !options.approveSha256 || !fingerprintPattern.test(options.approveSha256)) refuse();
          const serialized = readBundle(options.in!);
          const envelopeSha256 = sha256(serialized);
          if (!equalFingerprint(envelopeSha256, options.approveSha256)) refuse();
          const privateKey = readPrivateKey(options.privateKey);
          const backend = deps.backend ? deps.backend() : (initialize(), defaultFileSealedBackend());
          if (!backend) refuse();
          await confirmTyped(envelopeSha256, `manual-untrusted import · target ${options.to} · fingerprint ${fingerprint} · SHA ${envelopeSha256}. Verify source out of band; type SHA256: `, ask);
          const result = await importSealedStaticMigration({ serialized, targetMachine: options.to,
            targetKeyVersion: keyVersion, targetPublicKey: publicKey, targetPrivateKey: privateKey,
            pinnedFingerprint: fingerprint, approval: { mode: 'manual-untrusted', envelopeSha256,
              sourceConfirmedOutOfBand: true }, backend });
          io.log(`sealed import ${result.status} · static=${result.staticCount} · bundleId=${result.bundleId} · no source deletion`);
        }
        exit(0);
      } catch (error) {
        if (error instanceof SealedImportOutcomeError) {
          if (error.outcome === 'not-applied') {
            io.error(`sealed import not-applied · bundleId=${error.bundleId} · destination store remains empty; safe to retry · no values displayed`);
          } else if (error.outcome === 'needs-verification') {
            io.error(`sealed import needs-verification · bundleId=${error.bundleId} · rename may have landed without confirmed directory fsync; inspect store or rerun import to confirm already-applied · no values displayed`);
          } else {
            io.error(`secret move refused · conflict · bundleId=${error.bundleId} · destination store unchanged · no values displayed or partial restore authorized`);
          }
          exit(1);
          return;
        }
        io.error('secret move refused · no values displayed or partial restore authorized');
        exit(1);
      }
    });
  return move;
}
