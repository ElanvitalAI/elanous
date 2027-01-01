import { spawn } from 'node:child_process';
import { registerMemberAppCommands } from './app-commands/index.js';
import { registerWhy } from './app-commands/why.js';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { debug } from '../debug/log.js';
import { nexusRootDir } from '../nexus/paths.js';
import { parseAppManifest, type AppManifest } from '../nexus/apps/app-contract.js';
import { createAppLifecycleStore, type AppLifecycleStore } from '../nexus/apps/app-db.js';
import { appManifestToOpenApi, serializeOpenApi } from '../nexus/apps/app-openapi.js';
import { planAppApiRoleChecks } from '../nexus/apps/app-api-contract-check.js';
import { createAppSourceSnapshot, restoreAppSourceSnapshot, type AppSourceSnapshotOptions } from '../nexus/apps/app-source-snapshot.js';
import { createObjectStore, readRawConfig, resolveStorageConfig, type ObjectStore } from '../storage/object-store.js';

export interface AppBuildInput {
  readonly appSlug: string;
  readonly deploymentId: string;
  readonly sourceRoot: string;
  readonly expectedFingerprint?: string;
}

export interface AppBuildSource {
  readonly fingerprint: string;
  readonly sourceRevisionId: string;
  readonly sourcePath: string;
}

export interface AppCliDeps {
  readonly appsRoot?: string;
  readonly readFile?: typeof readFileSync;
  readonly objectStore?: Pick<ObjectStore, 'put' | 'get' | 'head' | 'list'>;
  readonly recordSnapshotEvent?: AppSourceSnapshotOptions['record'];
  readonly prepareBuildSource?: (input: AppBuildInput) => AppBuildSource;
  readonly buildFromSource?: (input: AppBuildSource) => void | Promise<void>;
  readonly write?: (text: string) => void;
  readonly error?: (text: string) => void;
  readonly setExitCode?: (code: number) => void;
  readonly lifecycleStore?: AppLifecycleStore;
}

function defaultObjectStore(): Pick<ObjectStore, 'put' | 'get' | 'head' | 'list'> {
  const configDir = getElanousConfigDir();
  return createObjectStore(resolveStorageConfig(readRawConfig(join(configDir, 'config.json'))));
}

function prepareBuildSource(input: AppBuildInput, store: Pick<ObjectStore, 'put' | 'get' | 'head' | 'list'>,
  record: AppSourceSnapshotOptions['record']): AppBuildSource {
  const snapshotOptions: Omit<AppSourceSnapshotOptions, 'objectStore' | 'record'> = {
    appSlug: input.appSlug,
    deploymentId: input.deploymentId,
    sourceRoot: input.sourceRoot,
  };
  const expectedFingerprint = input.expectedFingerprint
    ?? createAppSourceSnapshot({ ...snapshotOptions, objectStore: store, record }).fingerprint;
  const restored = restoreAppSourceSnapshot({ ...snapshotOptions, objectStore: store, record, expectedFingerprint });
  return { fingerprint: restored.fingerprint, ...restored.nextBuildInput };
}

function runAppBuild(source: AppBuildSource): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('bun', ['run', 'build'], {
      cwd: source.sourcePath,
      env: { ...process.env, ELANOUS_APP_SOURCE_PATH: source.sourcePath, ELANOUS_APP_SOURCE_REVISION_ID: source.sourceRevisionId },
      stdio: ['inherit', 'pipe', 'inherit'],
    });
    child.stdout?.pipe(process.stderr);
    child.once('error', () => reject(new Error('app build failed')));
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error('app build failed')));
  });
}

export function renderAppOpenApi(slug: string, appsRoot: string, readFile: typeof readFileSync = readFileSync): string {
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) || slug.includes('--') || slug.length > 63) {
    throw new Error('invalid app slug');
  }
  return renderAppOpenApiAt(slug, join(appsRoot, slug), readFile);
}

function renderAppOpenApiAt(slug: string, appDir: string, readFile: typeof readFileSync): string {
  return serializeOpenApi(appManifestToOpenApi(readAppManifestAt(slug, appDir, readFile)));
}

function readAppManifestAt(slug: string, appDir: string, readFile: typeof readFileSync): AppManifest {
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) || slug.includes('--') || slug.length > 63) {
    throw new Error('invalid app slug');
  }
  const source = readFile(join(appDir, 'app.yaml'), 'utf8');
  const parsed = parseAppManifest(String(source));
  if (!parsed.ok) throw new Error(`invalid app contract (${parsed.errors.map(issue => `${issue.path}: ${issue.reason}`).join('; ')})`);
  if (parsed.manifest.slug !== slug) throw new Error('app slug does not match its directory');
  return parsed.manifest;
}

export function renderAppRoleChecks(slug: string, appsRoot: string, readFile: typeof readFileSync = readFileSync): string {
  return `${JSON.stringify(planAppApiRoleChecks(readAppManifestAt(slug, join(appsRoot, slug), readFile)))}\n`;
}

export function registerAppCommands(program: Command, deps: AppCliDeps = {}): void {
  const app = program.command('app').description('Validate, build and share local apps');
  registerMemberAppCommands(app);
  registerWhy(app, deps.appsRoot);
  // DESKTOP-APPS-FIND-RUN PR2 — share an app person to person through the compute-grant code door (code · link · QR).
  app.command('publish <folder>')
    .description('Share the app in <folder> (its elanous-app.json) — prints a code, a link and a QR; people add it in Apps')
    .option('--seats <n>', 'how many devices may add it (default: anyone with the code)')
    .option('--expires <date>', 'the code ends (YYYY-MM-DD = end of that day UTC, or ISO time)')
    .option('--from <text>', 'who people see as the sharer, e.g. "KD class" (default: the manifest publisher)')
    .option('--base <url>', 'relay address people reach (default: compute-grant.yaml relay.public_base)')
    .option('--qr-png <path>', 'also write the QR as a PNG (for a lecture screen)')
    .action(async (folder: string, o: { seats?: string; expires?: string; from?: string; base?: string; qrPng?: string }) => {
      const { publishAppFolder } = await import('../kit/compute-grant/app-share.js');
      const { GrantStore } = await import('../kit/compute-grant/store.js');
      const { grantDbPath, relayBase } = await import('../kit/compute-grant/cli.js');
      const { loadGrantPolicy } = await import('../kit/compute-grant/policy.js');
      const { loadDesktopAppsPolicy } = await import('../nexus/apps/app-catalog.js');
      const { qrPng, qrText } = await import('../kit/compute-grant/qr.js');
      const { writeFileSync } = await import('node:fs');
      const expires = o.expires ? (/^\d{4}-\d{2}-\d{2}$/.test(o.expires) ? `${o.expires}T23:59:59.000Z` : new Date(o.expires).toISOString()) : null;
      const store = new GrantStore(grantDbPath());
      const r = publishAppFolder(folder, {
        store, policy: loadDesktopAppsPolicy(), base: relayBase(loadGrantPolicy(), o.base),
        ...(o.from ? { from: o.from } : {}), seats: o.seats ? Number(o.seats) : null, expiresAt: expires,
      });
      store.close();
      if (!r.ok) { process.stderr.write(`app publish: ${r.error}\n`); process.exitCode = 1; return; }
      const out = (line: string) => process.stdout.write(`${line}\n`);
      out(`${r.manifest.name} (${r.manifest.id} ${r.manifest.version}) · shared as ${r.share.label}`);
      out(`code  ${r.share.code}   (${r.share.seats ?? 'any number of'} devices${r.share.expires_at ? ` · until ${r.share.expires_at}` : ''})`);
      out(`link  ${r.link}`);
      out(`app   ${r.deepLink}`);
      if (o.qrPng) { const p = resolve(o.qrPng); writeFileSync(p, qrPng(r.link)); out(`qr    ${p}`); }
      out(qrText(r.link));
      out('People add it in Apps › «Paste a code or link». Keep `eln grant serve` running so they can reach this machine.');
    });
  // INSTANT-APP-LINK — the key is only in this output; the list keeps its hash.
  app.command('link <app>')
    .description('A web link that opens one app made in the chat on a phone of the same private network')
    .option('--days <n>', 'how long it lives', '7')
    .action(async (slug: string, o: { days: string }) => {
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      const { createInstantAppStore } = await import('../instant-apps/store.js');
      const { instantAppsPolicy } = await import('../instant-apps/abilities.js');
      const { makeDesignLink } = await import('../nexus/api/design-link.js');
      const { APP_LINK_PATH } = await import('../nexus/api/app-link.js');
      const { tailnetBase } = await import('./design-cli.js');
      const kept = createInstantAppStore(join(effectiveInstanceRoot(), 'instant-apps'), instantAppsPolicy()).read(slug);
      const base = kept && await tailnetBase();
      if (!base) {
        process.stderr.write(kept ? 'This computer has no address on the private network\n' : 'There is no app with that name\n');
        process.exitCode = 1;
        return;
      }
      const made = makeDesignLink({ folder: '', app: slug, days: Number(o.days) });
      process.stdout.write(`${base}${APP_LINK_PATH}${made.key}\nuntil ${made.expiresAt.slice(0, 10)} · end it: eln app unlink ${made.id}\n`);
    });
  app.command('unlink <id>')
    .description('End a web link of an app at once')
    .action(async (id: string) => {
      const { endDesignLink } = await import('../nexus/api/design-link.js');
      const done = endDesignLink(id);
      process.stdout.write(done ? 'ended\n' : 'There is no open link with that name\n');
      if (!done) process.exitCode = 1;
    });
  app.command('unshare <code>')
    .description('Withdraw a shared app code (devices that already added it keep it; new adds are refused)')
    .action(async (code: string) => {
      const { GrantStore } = await import('../kit/compute-grant/store.js');
      const { grantDbPath } = await import('../kit/compute-grant/cli.js');
      const { normalizeShareCode } = await import('../kit/compute-grant/policy.js');
      const store = new GrantStore(grantDbPath());
      const done = store.revokeAppShare(normalizeShareCode(code) ?? code);
      store.close();
      process.stdout.write(done ? `withdrawn ${code}\n` : 'nothing to withdraw (unknown or already withdrawn)\n');
    });
  app.command('lifecycle <slug>')
    .description('Read the durable app lifecycle history and tile projection')
    .action((slug: string) => {
      const write = deps.write ?? ((text: string) => process.stdout.write(text));
      const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
      const owned = !deps.lifecycleStore;
      const lifecycle = deps.lifecycleStore ?? createAppLifecycleStore();
      try {
        write(`${JSON.stringify({ appSlug: slug, ...lifecycle.view(slug) })}\n`);
      } catch (error) {
        process.stderr.write(`app lifecycle: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(1);
      } finally { if (owned) lifecycle.close(); }
    });
  // APP-BUILD-LOCAL-PATH — (re)start a locally built app (eln-app.json) with its capability env injected by eln:
  // key values are read here and go only into the child process env; output carries names and URLs only.
  app.command('run-local <dir>')
    .description('Start a locally built app on a free 31500-31599 port with eln-injected capability env and share that port on the tailnet')
    .action(async (dir: string) => {
      const write = deps.write ?? ((text: string) => process.stdout.write(text));
      const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
      try {
        const { startLocalApp } = await import('../graph-runner/app-build/local-build.js');
        const result = await startLocalApp(resolve(dir));
        write(`${JSON.stringify(result)}\n`);
        if (!result.started) setExitCode(1);
      } catch (error) {
        process.stderr.write(`app run-local: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(1);
      }
    });
  app.command('openapi <slug>')
    .description('Generate deterministic OpenAPI 3.1 JSON from a local app contract')
    .action((slug: string) => {
      const write = deps.write ?? ((text: string) => process.stdout.write(text));
      const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
      try {
        write(renderAppOpenApi(slug, deps.appsRoot ?? join(nexusRootDir(), 'apps'), deps.readFile));
      } catch (error) {
        process.stderr.write(`app openapi: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(1);
      }
    });

  app.command('role-checks <slug>')
    .description('Plan deterministic allowed and denied API role checks from a local app contract')
    .action((slug: string) => {
      const write = deps.write ?? ((text: string) => process.stdout.write(text));
      const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
      try {
        write(renderAppRoleChecks(slug, deps.appsRoot ?? join(nexusRootDir(), 'apps'), deps.readFile));
      } catch (error) {
        process.stderr.write(`app role-checks: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(1);
      }
    });

  app.command('build <slug>')
    .description('Build one app from a verified immutable source snapshot')
    .requiredOption('--deployment-id <id>', 'deployment revision id')
    .option('--fingerprint <sha256>', 'reuse an existing source snapshot fingerprint')
    .action(async (slug: string, options: { deploymentId: string; fingerprint?: string }) => {
      const write = deps.write ?? ((text: string) => process.stdout.write(text));
      const error = deps.error ?? ((text: string) => process.stderr.write(text));
      const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
      try {
        const appsRoot = deps.appsRoot ?? join(nexusRootDir(), 'apps');
        const record = deps.recordSnapshotEvent ?? ((entry: Parameters<AppSourceSnapshotOptions['record']>[0]) => {
          debug.log('nexus.app.source-snapshot', entry.kind, { ...entry });
        });
        const source = (deps.prepareBuildSource ?? ((input) => prepareBuildSource(input, deps.objectStore ?? defaultObjectStore(), record)))({
          appSlug: slug,
          deploymentId: options.deploymentId,
          sourceRoot: join(appsRoot, slug),
          ...(options.fingerprint !== undefined ? { expectedFingerprint: options.fingerprint } : {}),
        });
        renderAppOpenApiAt(slug, source.sourcePath, deps.readFile ?? readFileSync);
        await (deps.buildFromSource ?? runAppBuild)(source);
        write(`${JSON.stringify({ appSlug: slug, deploymentId: options.deploymentId, fingerprint: source.fingerprint,
          sourceRevisionId: source.sourceRevisionId, sourcePath: source.sourcePath })}\n`);
      } catch (caught) {
        error(`app build: ${caught instanceof Error ? caught.message : String(caught)}\n`);
        setExitCode(1);
      }
    });
}
