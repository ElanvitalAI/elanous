import type { Command } from 'commander';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { stdout } from 'node:process';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug, redactSecretText } from '../debug/log.js';
import { generateIndexKeyPair } from './signed-index.js';
import { installTemplateBundle, publishTemplateBundle, type TemplateMarketKey } from './template.js';

/**
 * `eln plugin market template publish|install` — the real CLI door for the template-bundle market.
 *
 * Everything lives under the selected config dir (`--config-dir` / `ELANOUS_STATE_DIR`, via elanousStateRoot):
 *   <root>/market/templates/            signed catalog + artifacts (publish target, install source)
 *   <root>/market/template-signing-key.json   publisher key (created once, 0600, never overwritten)
 *   <root>/universe/_templates/<name>/  installed template (never overwritten)
 * so an isolated universe never reads or writes another universe's market, key, or templates.
 */

interface TemplateMarketPaths {
  readonly root: string;
  readonly marketDir: string;
  readonly keyFile: string;
  readonly universeRoot: string;
}

function templateMarketPaths(root: string = elanousStateRoot(), overrides: { marketDir?: string; universeRoot?: string } = {}): TemplateMarketPaths {
  return {
    root,
    marketDir: resolve(overrides.marketDir ?? join(root, 'market', 'templates')),
    keyFile: join(root, 'market', 'template-signing-key.json'),
    universeRoot: resolve(overrides.universeRoot ?? join(root, 'universe')),
  };
}

type Trusted = { keyId: string; publicKey: string };

/** Load the publisher key, creating it exactly once. An existing key file is never rewritten. */
function loadOrCreateSigningKey(keyFile: string): TemplateMarketKey {
  if (existsSync(keyFile)) {
    const key = JSON.parse(readFileSync(keyFile, 'utf8')) as Partial<TemplateMarketKey>;
    if (typeof key.keyId !== 'string' || typeof key.publicKey !== 'string' || typeof key.privateKeyPem !== 'string') {
      throw new Error(`invalid signing key file: ${keyFile}`);
    }
    return { keyId: key.keyId, publicKey: key.publicKey, privateKeyPem: key.privateKeyPem };
  }
  mkdirSync(dirname(keyFile), { recursive: true });
  const key = generateIndexKeyPair();
  writeFileSync(keyFile, JSON.stringify(key), { flag: 'wx', mode: 0o600 });
  chmodSync(keyFile, 0o600);
  return key;
}

function parseTrustedKey(spec: string): Trusted {
  const colon = spec.indexOf(':');
  if (colon < 1 || colon === spec.length - 1) throw new Error('trusted key must be <keyId>:<base64 publicKey>');
  return { keyId: spec.slice(0, colon), publicKey: spec.slice(colon + 1) };
}

function publishTemplateCommand(input: {
  templateDir: string; name: string; version: string; marketName: string; displayName: string; paths: TemplateMarketPaths;
}): { name: string; version: string; graphHash: string; sha256: string; marketDir: string; keyId: string; publicKey: string } {
  const key = loadOrCreateSigningKey(input.paths.keyFile);
  mkdirSync(input.paths.marketDir, { recursive: true });
  const published = publishTemplateBundle({
    templateDir: resolve(input.templateDir), outDir: input.paths.marketDir, name: input.name, version: input.version,
    market: { name: input.marketName, displayName: input.displayName }, key,
  });
  return { name: published.name, version: published.version, graphHash: published.graphHash, sha256: published.artifact.sha256,
    marketDir: input.paths.marketDir, keyId: key.keyId, publicKey: key.publicKey };
}

function installTemplateCommand(input: {
  name: string; version: string; paths: TemplateMarketPaths; trustedKeys: readonly Trusted[];
}) {
  // The local publisher key is trusted only for this config dir's own market; a foreign market needs `--trust`.
  const trusted = [...input.trustedKeys];
  if (input.paths.marketDir === templateMarketPaths(input.paths.root).marketDir && existsSync(input.paths.keyFile)) {
    const { keyId, publicKey } = loadOrCreateSigningKey(input.paths.keyFile);
    trusted.push({ keyId, publicKey });
  }
  return installTemplateBundle({
    marketDir: input.paths.marketDir, name: input.name, version: input.version,
    universeRoot: input.paths.universeRoot, trustedKeys: trusted,
  });
}

export function registerTemplateMarketCommands(market: Command, deps: { trustedKeys: () => readonly Trusted[] }): void {
  const fail = (json: boolean | undefined, label: string, error: unknown): void => {
    const cause = redactSecretText(error instanceof Error ? error.message : String(error));
    if (json) stdout.write(JSON.stringify({ event: 'failed', command: label, cause }) + '\n');
    else console.error(`plugin market template ${label} failed: ${cause}`);
    process.exitCode = 1;
  };
  const template = market.command('template').description('Publish and install graph v2 ⊕ agent template bundles in the selected config dir');
  template.command('publish <dir>').description('Validate (graph v2 schema + lowering ⊕ agent lint) and publish a template dir to the signed local template market')
    .requiredOption('--name <name>', 'Template name')
    .requiredOption('--version <version>', 'Template version (x.y.z)')
    .option('--market-name <name>', 'Market name', 'local-templates')
    .option('--market-display <name>', 'Market display name', 'Local Templates')
    .option('--market-dir <dir>', 'Market directory (default: <config-dir>/market/templates)')
    .option('--json', 'Print the result as one JSON line')
    .action((dir: string, opts: { name: string; version: string; marketName: string; marketDisplay: string; marketDir?: string; json?: boolean }) => {
      try {
        const result = publishTemplateCommand({ templateDir: dir, name: opts.name, version: opts.version, marketName: opts.marketName,
          displayName: opts.marketDisplay, paths: templateMarketPaths(elanousStateRoot(), { marketDir: opts.marketDir }) });
        debug.log('market.template.cli', 'publish', { name: result.name, version: result.version, graphHash: result.graphHash });
        if (opts.json) stdout.write(JSON.stringify({ event: 'published', ...result }) + '\n');
        else console.log(`Published template ${result.name}@${result.version} (graph ${result.graphHash.slice(0, 12)}) to ${result.marketDir}\nTrust key: ${result.keyId}:${result.publicKey}`);
      } catch (error) { fail(opts.json, 'publish', error); }
    });
  template.command('install <name>').description('Install a signed template into the selected config dir universe; never overwrites')
    .requiredOption('--version <version>', 'Template version')
    .option('--market-dir <dir>', 'Market directory (default: <config-dir>/market/templates)')
    .option('--universe-root <dir>', 'Universe root (default: <config-dir>/universe)')
    .option('--trust <keyId:publicKey>', 'Additionally trust a publisher key', (value: string, all: string[]) => [...all, value], [] as string[])
    .option('--json', 'Print the result as one JSON line')
    .action((name: string, opts: { version: string; marketDir?: string; universeRoot?: string; trust: string[]; json?: boolean }) => {
      try {
        const paths = templateMarketPaths(elanousStateRoot(), { marketDir: opts.marketDir, universeRoot: opts.universeRoot });
        const result = installTemplateCommand({ name, version: opts.version, paths,
          trustedKeys: [...deps.trustedKeys(), ...opts.trust.map(parseTrustedKey)] });
        debug.log('market.template.cli', 'install', { name, version: opts.version, ok: result.ok });
        if (!result.ok) {
          if (opts.json) stdout.write(JSON.stringify({ event: 'blocked', reason: result.reason, card: result.card }) + '\n');
          else console.error(result.card.message);
          process.exitCode = 1;
          return;
        }
        if (opts.json) stdout.write(JSON.stringify({ event: 'installed', ...result }) + '\n');
        else console.log(`${result.alreadyInstalled ? 'Already installed' : 'Installed'} template ${result.name}@${result.version} → ${result.installed.graph}`);
      } catch (error) { fail(opts.json, 'install', error); }
    });
}
