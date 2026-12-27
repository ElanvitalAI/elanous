// HEAVY-REMOTE-TSC-OOM — Heavy remote main-delta tsc OOM retries on another host as infra unmeasured
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ensurePrLandHeavyRemote } from '../../../cli/pr-land-heavy-remote.js';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { GATE_REMOTE_DEFAULTS, type RemoteRunOptions } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MAIN_DELTA_SCRIPT = resolve('scripts/ci-typecheck-main-delta.sh');
const RETIRED_HOSTS = ['minim5', 'mbp', 'mshq', 'aws1', 'aws2', 'gcp1'] as const;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Sim',
      GIT_AUTHOR_EMAIL: 'sim@elanous.invalid',
      GIT_COMMITTER_NAME: 'Sim',
      GIT_COMMITTER_EMAIL: 'sim@elanous.invalid',
    },
  }).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAVY-REMOTE-TSC-OOM',
    title: 'Heavy remote main-delta tsc OOM retries on another host as infra unmeasured',
    async run(ctx) {
      const root = ctx.universeRoot;
      const seed = ctx.seed;
      const repo = join(root, 'repo');
      const bin = join(root, 'bin');
      const home = join(root, 'home');
      const tmp = join(root, 'tmp');
      const stateDir = join(root, 'state');
      const ledgerPath = join(root, 'ledger');
      const missingPolicy = join(root, 'missing-policy');
      const evidenceDir = join(root, 'evidence');
      const nodeOptionsLog = join(root, 'node-options.log');

      mkdirSync(join(repo, 'node_modules'), { recursive: true });
      mkdirSync(bin, { recursive: true });
      mkdirSync(tmp, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(join(home, 'source/elanous-agent/scripts/land'), { recursive: true });
      mkdirSync(join(home, 'source/elanous-agent/graphs/policies'), { recursive: true });
      writeFileSync(join(home, 'source/elanous-agent/scripts/land/tsc-radius.ts'), 'fake\n');
      writeFileSync(join(home, 'source/elanous-agent/graphs/policies/tsc-radius.yaml'), 'fake\n');

      git(repo, 'init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'package.json'), '{}\n');
      git(repo, 'add', 'package.json');
      git(repo, 'commit', '-qm', 'baseline');
      const mainSha = git(repo, 'rev-parse', 'HEAD');
      const headSha = String(seed % 10).repeat(40);

      // Fake `bun` binary that records NODE_OPTIONS and simulates baseline V8 OOM or TS diagnostic failure.
      const fakeBun = join(bin, 'bun');
      writeFileSync(
        fakeBun,
        [
          '#!/bin/sh',
          'printf "%s:%s\\n" "$6" "${NODE_OPTIONS:-}" >> "$SIM_NODE_OPTIONS_LOG"',
          'case "$6" in',
          '  main-delta:baseline)',
          '    if [ "$SIM_MODE" = "oom" ]; then',
          '      echo "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory" >&2',
          '      exit 134',
          '    fi',
          '    ;;',
          '  main-delta:integration)',
          '    if [ "$SIM_MODE" = "ts-diag" ]; then',
          '      echo "src/bad.ts(1,1): error TS2322: Type \'number\' is not assignable to type \'string\'."',
          '      exit 2',
          '    fi',
          '    ;;',
          'esac',
          'exit 0',
        ].join('\n') + '\n',
      );
      chmodSync(fakeBun, 0o755);

      const savedEnv = {
        RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER,
        RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY,
        ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
        ELANOUS_CONFIG_DIR: process.env.ELANOUS_CONFIG_DIR,
      };

      try {
        setElanousConfigDir(stateDir);
        process.env.ELANOUS_STATE_DIR = stateDir;
        process.env.RESOURCE_FACTS_LEDGER = ledgerPath;
        process.env.RESOURCE_FACTS_POLICY = missingPolicy;

        for (const host of RETIRED_HOSTS) {
          recordWorldEvents(
            [{
              event: 'world-actor',
              at: '2026-12-13T00:00:00.000Z',
              by: 'loop:guardian',
              actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta: { registryState: 'retired' } },
            }],
            ledgerPath,
          );
        }

        // Host 1 (32 ncpu, 64GB, priority 1) vs Host 2 (31 ncpu, 64GB, priority 2)
        const hostSmall = `sim${seed}a`;
        const hostLarge = `sim${seed}b`;
        const nowIso = new Date().toISOString();
        recordWorldEvents(
          [
            {
              event: 'world-actor',
              at: '2026-12-13T00:00:00.000Z',
              by: 'loop:guardian',
              actor: {
                id: `host:${hostSmall}`,
                kind: 'host',
                mode: 'owner',
                registered: true,
                host: hostSmall,
                owner: 'RES',
                meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready', ncpu: 32, load1: 0, memAvailGb: 64, factsAt: nowIso },
              },
            },
            {
              event: 'world-actor',
              at: '2026-12-13T00:00:00.000Z',
              by: 'loop:guardian',
              actor: {
                id: `host:${hostLarge}`,
                kind: 'host',
                mode: 'owner',
                registered: true,
                host: hostLarge,
                owner: 'RES',
                meta: { roles: ['gate'], health: 'healthy', priority: 2, registryHealth: 'ready', ncpu: 31, load1: 0, memAvailGb: 64, factsAt: nowIso },
              },
            },
          ],
          ledgerPath,
        );
        resetResourceFactsCache();

        const runDeltaScript = (mode: 'ok' | 'oom' | 'ts-diag') =>
          spawnSync('bash', [MAIN_DELTA_SCRIPT, mainSha], {
            cwd: repo,
            encoding: 'utf8',
            env: {
              ...process.env,
              HOME: home,
              PATH: `${bin}:${process.env.PATH ?? ''}`,
              TMPDIR: tmp,
              SIM_MODE: mode,
              SIM_NODE_OPTIONS_LOG: nodeOptionsLog,
            },
          });

        // E1: Direct check of scripts/ci-typecheck-main-delta.sh on baseline V8 heap OOM (no TS diagnostics).
        const directOom = runDeltaScript('oom');
        if (
          directOom.status !== 2
          || !/^error: TSC_MAIN_DELTA_OOM label=baseline \(infra unmeasured; retry another host\)$/m.test(directOom.stderr)
        ) {
          return simWorldFailure(
            'baseline tsc V8 heap OOM was not pinned with TSC_MAIN_DELTA_OOM',
            JSON.stringify({ status: directOom.status, stderr: directOom.stderr }),
          );
        }

        // C1 (heap budget): ci-typecheck-main-delta.sh passes --max-old-space-size=12288.
        const recordedOptions = readFileSync(nodeOptionsLog, 'utf8');
        if (!recordedOptions.includes('--max-old-space-size=12288')) {
          return simWorldFailure(
            'main-delta typecheck did not set expected heap budget',
            JSON.stringify({ recordedOptions }),
          );
        }

        // U1 / C1: Synthetic baseline OOM on first host -> classified infra-unmeasured and retried on larger host.
        const calls: string[] = [];
        const observed: Record<string, unknown>[] = [];
        let simMode: 'first-oom' | 'all-oom' | 'ts-diag' = 'first-oom';

        const runRemote = (options: RemoteRunOptions) => {
          calls.push(options.host);
          const mode: 'ok' | 'oom' | 'ts-diag' =
            simMode === 'all-oom' ? 'oom' : simMode === 'ts-diag' ? 'ts-diag' : calls.length === 1 ? 'oom' : 'ok';
          const r = runDeltaScript(mode);
          return {
            kind: 'ran' as const,
            rc: r.status ?? 255,
            stdout: Buffer.from(r.stdout + (r.status === 0 ? '[pr-land-extra-gates] pass global=measured interference=measured files=1\n' : '')),
            stderr: Buffer.from(r.stderr),
            commit: headSha,
            host: options.host,
            ms: 1,
          };
        };

        const baseInput = { pr: 53516 + seed, head: headSha, main: mainSha, repo, evidenceDir };
        const deps = {
          settings: { ...GATE_REMOTE_DEFAULTS, host: hostSmall, slotWaitSeconds: 0 },
          runRemote,
          observe: (_event: string, data: Record<string, unknown>) => observed.push(data),
          warmReuseConfig: () => undefined,
          landShadowSamples: () => undefined,
        };

        const retryPass = ensurePrLandHeavyRemote(baseInput, deps);
        if (!retryPass.ok || retryPass.source !== 'remote' || retryPass.host !== hostLarge) {
          return simWorldFailure(
            'heavy-remote did not retry OOM on the second gate host and pass',
            JSON.stringify({ retryPass, calls }),
          );
        }
        if (calls.length !== 2 || calls[0] !== hostSmall || calls[1] !== hostLarge) {
          return simWorldFailure(
            'heavy-remote host retry sequence mismatch',
            JSON.stringify({ calls, expected: [hostSmall, hostLarge] }),
          );
        }
        const oomEvent = observed.find((ev) => ev.attemptedHost === hostSmall);
        if (!oomEvent || oomEvent.outcome !== 'unmeasured' || oomEvent.reason !== 'tsc-main-delta-oom') {
          return simWorldFailure(
            'heavy-remote did not classify baseline OOM as infra-unmeasured with tsc-main-delta-oom',
            JSON.stringify({ observed }),
          );
        }

        // C1 (all hosts OOM): classified as infra-unmeasured (never 'fail'), retry exhausted.
        calls.length = 0;
        observed.length = 0;
        simMode = 'all-oom';
        const exhausted = ensurePrLandHeavyRemote({ ...baseInput, pr: 63516 + seed }, deps);
        if (
          exhausted.ok
          || exhausted.source !== 'unmeasured'
          || !exhausted.reason?.startsWith('tsc-main-delta-oom (infra unmeasured; retry exhausted)')
        ) {
          return simWorldFailure(
            'exhausted OOM retries were not classified as infra-unmeasured',
            JSON.stringify({ exhausted }),
          );
        }
        if (observed.some((ev) => ev.outcome === 'fail') || !observed.some((ev) => ev.outcome === 'unmeasured')) {
          return simWorldFailure(
            'exhausted OOM emitted gate failure instead of unmeasured',
            JSON.stringify({ observed }),
          );
        }

        // Edge: real TS diagnostic failure must NOT be classified as OOM and must NOT retry.
        calls.length = 0;
        observed.length = 0;
        simMode = 'ts-diag';
        const diagFail = ensurePrLandHeavyRemote({ ...baseInput, pr: 73516 + seed }, deps);
        if (observed.length === 0) {
          return simWorldFailure('diagnostic failure emitted no gate observation', JSON.stringify({ diagFail, calls, observed }));
        }
        if (diagFail.ok || calls.length !== 1 || observed.some((ev) => ev.outcome !== 'fail')) {
          return simWorldFailure(
            'diagnostic failure was misclassified or retried as OOM',
            JSON.stringify({ diagFail, calls, observed }),
          );
        }

        ctx.recorder.event('heavy-remote-tsc-oom', {
          seed,
          hosts: [hostSmall, hostLarge],
          retryHost: retryPass.host,
          oomReason: oomEvent.reason,
          exhaustedReason: exhausted.reason,
        });
        ctx.recorder.event('simkit.metric', { retryHosts: 2 });
        return { ok: true };
      } finally {
        if (savedEnv.RESOURCE_FACTS_LEDGER === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
        else process.env.RESOURCE_FACTS_LEDGER = savedEnv.RESOURCE_FACTS_LEDGER;
        if (savedEnv.RESOURCE_FACTS_POLICY === undefined) delete process.env.RESOURCE_FACTS_POLICY;
        else process.env.RESOURCE_FACTS_POLICY = savedEnv.RESOURCE_FACTS_POLICY;
        if (savedEnv.ELANOUS_STATE_DIR === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = savedEnv.ELANOUS_STATE_DIR;
        if (savedEnv.ELANOUS_CONFIG_DIR === undefined) delete process.env.ELANOUS_CONFIG_DIR;
        else process.env.ELANOUS_CONFIG_DIR = savedEnv.ELANOUS_CONFIG_DIR;
        resetResourceFactsCache();
      }
    },
  },
];
