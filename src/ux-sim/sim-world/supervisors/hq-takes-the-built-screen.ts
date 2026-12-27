// HQ-TAKES-THE-BUILT-SCREEN — HQ takes the web screen another server already built from the same commit
// Drives the real railLedgerRun -> createRailInstallDevice -> createBuiltScreenPool -> verifyWebScreenDir path
// against fake host directories in ctx.universeRoot.
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { PWA_BUILD_MARKER } from '../../../cli/pwa-build.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import {
  createRailInstallDevice,
  RAIL_EDGE_CHECKOUT,
  verifyWebScreenDir,
  type RailInstallOutcome,
} from '../../../kit/stage-ledger/rail-world-install.js';
import type { SimWorldScenario } from '../types.js';

const exec = promisify(execFile);

function writeScreen(outDir: string, commit: string, complete: boolean): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'index.html'), '<!doctype html><html><body>elanous</body></html>\n');
  writeFileSync(join(outDir, PWA_BUILD_MARKER), JSON.stringify({ commit, builtAt: '2026-12-25T13:31:00Z' }));
  if (complete) {
    mkdirSync(join(outDir, '_next/static'), { recursive: true });
    writeFileSync(join(outDir, '_next/static/app.js'), 'console.log("ok");\n');
  }
}

async function runInstallScenario(opts: {
  readonly root: string;
  readonly sha: string;
  readonly hosts: readonly string[];
  readonly prebuilt?: Readonly<Record<string, { readonly commit: string; readonly complete: boolean }>>;
  readonly slowHost?: string;
  /** what the policy names; the default names every worker */
  readonly named?: string | undefined;
  readonly cloud?: Readonly<Record<string, { readonly paid?: boolean; readonly paidApproved?: boolean; readonly preemptible?: boolean }>>;
  readonly slowWaitMs?: number;
}) {
  const { root, sha, hosts, prebuilt = {}, slowHost, slowWaitMs = 0 } = opts;
  mkdirSync(root, { recursive: true });
  const localWebBuildCount: Record<string, number> = Object.fromEntries(hosts.map(h => [h, 0]));
  const pwaDepsInstallCount: Record<string, number> = Object.fromEntries(hosts.map(h => [h, 0]));
  const outcomes = new Map<string, RailInstallOutcome>();
  const finishedOrder: string[] = [];
  const slowGate = Promise.withResolvers<void>();
  let slowBuildSimulatedMs = 0;

  for (const host of hosts) {
    const checkoutDir = join(root, 'hosts', host, RAIL_EDGE_CHECKOUT);
    mkdirSync(join(checkoutDir, 'apps/pwa'), { recursive: true });
    const seed = prebuilt[host];
    if (seed) {
      writeScreen(join(checkoutDir, 'apps/pwa/out'), seed.commit, seed.complete);
    }
  }

  const device = createRailInstallDevice('hq', undefined, {
    origin: async () => 'https://example.invalid/repo.git',
    async run(host, argv) {
      const hostHome = join(root, 'hosts', host);
      const [bin, ...args] = argv;
      if (bin === 'sh' && args[0] === '-c') {
        const res = await exec('/bin/sh', args, { cwd: hostHome, timeout: 30_000 });
        return res.stdout;
      }
      if (bin === 'rm') {
        const target = args[args.length - 1]!;
        rmSync(target.startsWith('/') ? target : join(hostHome, target), { recursive: true, force: true });
        return '';
      }
      if (bin === 'cat') {
        const target = args[0]!;
        return readFileSync(target.startsWith('/') ? target : join(hostHome, target), 'utf8');
      }
      if (bin === 'git') {
        if (args.includes('rev-parse') && args.includes('--git-dir')) return '.git\n';
        if (args.includes('rev-parse') && args.includes('HEAD')) return `${sha}\n`;
        return '';
      }
      if (bin === 'bun' && args[0] === 'install') {
        if (args.some(a => a.endsWith('/apps/pwa'))) {
          pwaDepsInstallCount[host] = (pwaDepsInstallCount[host] ?? 0) + 1;
        }
        return '';
      }
      if (bin === 'env') {
        if (host === slowHost) {
          slowBuildSimulatedMs = slowWaitMs;
          await slowGate.promise;
        }
        const outDir = join(hostHome, RAIL_EDGE_CHECKOUT, 'apps/pwa/out');
        if (host !== 'hq' && prebuilt[host]) {
          return 'ok\n';
        }
        const check = verifyWebScreenDir(outDir, sha);
        if (!check.ok) {
          localWebBuildCount[host] = (localWebBuildCount[host] ?? 0) + 1;
          writeScreen(outDir, sha, true);
        }
        return 'ok\n';
      }
      if (bin === 'eln') return `elanous ${sha}\n`;
      return '';
    },
  });

  const facts = resolveFacts({
    policy: null,
    actors: hosts.map(host => ({
      id: `host:${host}`,
      kind: 'host' as const,
      host,
      declaredState: 'on' as const,
      state: 'on' as const,
      reason: null,
      meta: {
        tags: ['os:linux', 'role:hand', ...(host === 'hq' ? ['role:hq'] : [])],
        registryHealth: 'ready',
        health: 'healthy',
      },
    })),
  });
  const world = {
    ...facts,
    hosts: facts.hosts.map(h => ({ ...h, hq: h.host === 'hq', ...opts.cloud?.[h.host] })),
  };

  const railPromise = railLedgerRun([], {
    stateRoot: join(root, 'state'),
    host: 'hq',
    env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'sim:hq-takes-the-built-screen' },
    out: () => {},
    err: () => {},
    railAllowed: () => true,
    readWorldFacts: () => world,
    ...('named' in opts ? { screenFrom: opts.named } : { screenFrom: hosts.filter(h => h !== 'hq').join(' ') }),
    installHost: async call => {
      const outcome = await device(call);
      outcomes.set(call.host, outcome);
      finishedOrder.push(call.host);
      return outcome;
    },
    restartHQ: async () => {},
    afterHQ: async () => {},
    afterInstall: async () => {},
    observeHostFailure: () => {},
  }, { worldHosts: true, railDir: join(root, 'rail'), pin: sha });

  if (slowHost) {
    // Wait until HQ has already finished before releasing the >5m slow server.
    const deadline = Date.now() + 10_000;
    while (!finishedOrder.includes('hq') && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 10));
    }
  }
  const hqFinishedBeforeSlow = slowHost ? finishedOrder.includes('hq') && !finishedOrder.includes(slowHost) : false;
  if (slowHost) slowGate.resolve();

  const rc = await railPromise;
  const hqOutDir = join(root, 'hosts', 'hq', RAIL_EDGE_CHECKOUT, 'apps/pwa/out');
  return {
    rc,
    hqOutcome: outcomes.get('hq'),
    hqLocalWebBuildCount: localWebBuildCount.hq ?? 0,
    hqPwaDepsInstallCount: pwaDepsInstallCount.hq ?? 0,
    hqScreenCheck: verifyWebScreenDir(hqOutDir, sha),
    hqFinishedBeforeSlow,
    slowBuildSimulatedMs,
    installedHosts: [...outcomes.entries()].filter(([, o]) => o.ok && o.installedSha === sha).map(([h]) => h),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-TAKES-THE-BUILT-SCREEN',
    title: 'HQ takes the web screen another server already built from the same commit',
    async run(ctx) {
      const sha = 'a'.repeat(40);
      const otherSha = 'b'.repeat(40);
      const base = join(ctx.universeRoot, `hq-screen-${ctx.seed}-${ctx.engine}`);

      // C1: another server builds the screen of the same commit; HQ takes it, checks commit + servability, and does not build locally.
      const c1 = await runInstallScenario({
        root: join(base, 'c1'),
        sha,
        hosts: ['hq', 'worker-fast'],
      });
      assert.ok(
        c1.rc === 0
          && c1.hqOutcome?.screenFrom === 'worker-fast'
          && c1.hqOutcome?.screenChecked?.commit === true
          && c1.hqOutcome?.screenChecked?.servable === true
          && c1.hqOutcome?.localWebBuild === false
          && c1.hqLocalWebBuildCount === 0
          && c1.hqScreenCheck.ok === true
          && c1.hqScreenCheck.commit === sha,
        'C1: HQ must take the same-commit screen from worker-fast, verify its commit mark and servability, and finish without a local web build',
      );

      // E1: no server has it, wrong commit, or incomplete screen -> HQ refuses and builds locally.
      const e1NoServer = await runInstallScenario({
        root: join(base, 'e1-no-server'),
        sha,
        hosts: ['hq'],
      });
      const e1WrongCommit = await runInstallScenario({
        root: join(base, 'e1-wrong-commit'),
        sha,
        hosts: ['hq', 'worker-wrong'],
        prebuilt: { 'worker-wrong': { commit: otherSha, complete: true } },
      });
      const e1Incomplete = await runInstallScenario({
        root: join(base, 'e1-incomplete'),
        sha,
        hosts: ['hq', 'worker-incomplete'],
        prebuilt: { 'worker-incomplete': { commit: sha, complete: false } },
      });
      assert.ok(
        e1NoServer.rc === 0 && e1NoServer.hqLocalWebBuildCount === 1 && e1NoServer.hqScreenCheck.ok && e1NoServer.hqScreenCheck.commit === sha
          && e1WrongCommit.rc === 0 && e1WrongCommit.hqLocalWebBuildCount === 1 && e1WrongCommit.hqOutcome?.screenFrom !== 'worker-wrong' && e1WrongCommit.hqScreenCheck.ok && e1WrongCommit.hqScreenCheck.commit === sha
          && e1Incomplete.rc === 0 && e1Incomplete.hqLocalWebBuildCount === 1 && e1Incomplete.hqOutcome?.screenFrom !== 'worker-incomplete' && e1Incomplete.hqScreenCheck.ok && e1Incomplete.hqScreenCheck.commit === sha,
        'E1: HQ must refuse wrong-commit and incomplete screens and build locally when no valid screen is available',
      );

      // E2: the screen opens HQ with its owner's rights. A cloud server and a spot are refused even when named, and nobody is named by default.
      const refusedGiver = async (name: string, more: Pick<Parameters<typeof runInstallScenario>[0], 'cloud' | 'named'>) => {
        const run = await runInstallScenario({ root: join(base, name), sha, hosts: ['hq', 'worker-fast'], ...more });
        return run.rc === 0 && run.hqLocalWebBuildCount === 1 && run.installedHosts.length === 2 && run.hqOutcome?.screenFrom === undefined && run.hqScreenCheck.ok;
      };
      assert.ok(await refusedGiver('e2-paid', { cloud: { 'worker-fast': { paid: true, paidApproved: true } } }), 'E2: HQ must not take its screen from a cloud server');
      assert.ok(await refusedGiver('e2-spot', { cloud: { 'worker-fast': { preemptible: true } } }), 'E2: HQ must not take its screen from a spot');
      assert.ok(await refusedGiver('e2-unnamed', { named: undefined }), 'E2: HQ must not take its screen from a server the policy does not name');

      // U1: 3-server install of one commit where worker-slow build is slowed past 5 minutes (>300_000 ms).
      const u1 = await runInstallScenario({
        root: join(base, 'u1'),
        sha,
        hosts: ['hq', 'worker-fast', 'worker-slow'],
        slowHost: 'worker-slow',
        slowWaitMs: 310_000,
      });
      assert.ok(
        u1.rc === 0
          && u1.slowBuildSimulatedMs > 300_000
          && u1.hqFinishedBeforeSlow === true
          && u1.hqLocalWebBuildCount === 0
          && u1.hqOutcome?.screenFrom === 'worker-fast'
          && u1.installedHosts.length === 3
          && u1.hqScreenCheck.ok && u1.hqScreenCheck.commit === sha,
        'U1: full 3-server install of one commit must finish with HQ reusing worker-fast screen without waiting for the >5m slow build',
      );

      ctx.recorder.event('hq-takes-the-built-screen', {
        c1From: c1.hqOutcome?.screenFrom,
        c1Checked: c1.hqOutcome?.screenChecked,
        e1Builds: [e1NoServer.hqLocalWebBuildCount, e1WrongCommit.hqLocalWebBuildCount, e1Incomplete.hqLocalWebBuildCount],
        u1SlowMs: u1.slowBuildSimulatedMs,
        u1Installed: u1.installedHosts.length,
      });
      return { ok: true };
    },
  },
];
