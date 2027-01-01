// SCREEN-BUILD-BEFORE-LANDING — the scene enters the shipped train landing path.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { livePorts, loadLandTrainPolicyFile, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (repo: string) => git(repo, 'rev-parse', 'HEAD');
function git(repo: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw Error(r.stderr || `git ${args.join(' ')} failed`);
  return r.stdout.trim();
}
function car(pr: number, head: string, files: string[]): Car {
  return { pr, head, files, changedLines: 1, priorRefusals: 0, receipt: `green-${pr}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCREEN-BUILD-BEFORE-LANDING',
  title: 'Screen-changing PRs enter the landing train and wait for the merged-tree web build',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'screen-build-before-land-'));
    const previousState = process.env.ELANOUS_STATE_DIR;
    const previousPolicy = process.env.ELANOUS_LAND_TRAIN_POLICY;
    const previousFactsLedger = process.env.RESOURCE_FACTS_LEDGER;
    try {
      const repo = join(root, 'repo'), state = join(root, 'state'), bin = join(root, 'bin');
      mkdirSync(repo, { recursive: true }); mkdirSync(state, { recursive: true }); mkdirSync(bin, { recursive: true });
      process.env.ELANOUS_STATE_DIR = state;
      const originLedger = join(state, 'events.jsonl');
      process.env.RESOURCE_FACTS_LEDGER = originLedger;
      // Two synthetic gate machines are outside the product boundary: the scene's remote-machine device.
      recordWorldEvents([
        ...['screen-a', 'screen-b'].map(host => ({ event: 'world-actor' as const, at: new Date().toISOString(), by: 'sim', actor: {
          id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, host, declaredState: 'live' as const,
          meta: { registryState: 'active', registryHealth: 'ready', health: 'healthy', tags: ['role:test-shard', 'role:gate'], ncpu: 8, load1: 0, memAvailGb: 64 },
        } })),
      ], originLedger);

      git(repo, 'init', '-qb', 'main'); git(repo, 'config', 'user.name', 'sim'); git(repo, 'config', 'user.email', 'sim@example.invalid');
      mkdirSync(join(repo, 'apps/pwa'), { recursive: true });
      writeFileSync(join(repo, 'apps/pwa', 'page.tsx'), 'export default function Page() { return null; }\n'); writeFileSync(join(repo, 'main-file'), 'base\n');
      git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
      const base = sha(repo);
      git(repo, 'remote', 'add', 'origin', repo);

      // This is the remote machine only. It reads the commit in the archive command and returns the observed build verdict;
      // timeout-page deliberately gives screen-a no verdict, forcing the product to ask screen-b.
      const ssh = join(bin, 'ssh');
      writeFileSync(ssh, `#!/bin/sh
set -eu
repo="${repo}"
host=""
for arg in "$@"; do
  case "$arg" in screen-a|screen-b) host="$arg";; esac
done
command="$*"
case "$command" in
  *"cat-file -e"*) echo yes; exit 0;;
esac
commit=$(printf '%s\\n' "$command" | grep -oE '[0-9a-f]{40}' | tail -1 || true)
page=$(git -C "$repo" show "$commit:apps/pwa/page.tsx" 2>/dev/null || true)
if printf '%s' "$page" | grep -q 'timeout page'; then printf '%s\\n' "$host" >> "${root}/timeout-hosts"; fi
# Hold the remote verdict until the first train run has returned.
while [ -e "${root}/hold-build" ]; do sleep 0.05; done
if printf '%s' "$page" | grep -q 'timeout page' && [ "$host" = screen-a ] && [ ! -e "${root}/timed-out" ]; then touch "${root}/timed-out"; exit 0; fi
if printf '%s' "$page" | grep -q 'broken page'; then echo 'Type error: invalid page export'; echo 'WEB_BUILD rc=1'; exit 0; fi
if printf '%s' "$page" | grep -q 'break-together' && git -C "$repo" cat-file -e "$commit:apps/pwa/first.tsx" 2>/dev/null; then echo 'Type error: combined screen export'; echo 'WEB_BUILD rc=1'; exit 0; fi
echo 'WEB_BUILD rc=0'
`);
      spawnSync('chmod', ['+x', ssh]);
      const pathBefore = process.env.PATH; process.env.PATH = `${bin}:${pathBefore ?? ''}`;

      const makePr = (from: string, file: string, contents: string, message: string) => {
        git(repo, 'checkout', '-q', '--detach', from);
        const target = join(repo, file); mkdirSync(join(target, '..'), { recursive: true }); writeFileSync(target, contents); git(repo, 'add', '.'); git(repo, 'commit', '-qm', message);
        return sha(repo);
      };
      const broken = makePr(base, 'apps/pwa/page.tsx', 'broken page\n', 'broken page PR');
      const timeout = makePr(base, 'apps/pwa/page.tsx', 'export default function TimeoutPage() { return null; } // timeout page\n', 'timeout page PR');
      const first = makePr(base, 'apps/pwa/first.tsx', 'export const First = () => null;\n', 'first screen PR');
      const combined = makePr(base, 'apps/pwa/page.tsx', 'export default function Page() { return null; } // break-together\n', 'combined screen PR');
      const unrelated = makePr(base, 'docs/unrelated.md', 'unrelated\n', 'unrelated PR');
      git(repo, 'update-ref', 'refs/heads/main', base); git(repo, 'update-ref', 'refs/remotes/origin/main', base);

      const landLog = join(root, 'land.log'), landScript = join(root, 'land.sh');
      writeFileSync(landScript, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${landLog}'\nexit 0\n`); spawnSync('chmod', ['+x', landScript]);
      const paths: LivePaths = { seatState: state, repo, tools: root, stateRoot: state, ledgerFile: join(state, 'train.jsonl'),
        landLock: join(state, 'land.lock'), predictorFile: join(state, 'predictor.json'), knowhowFile: join(state, 'knowhow.md'), landDirect: ['sh', landScript] };
      const policyFile = join(state, 'land-train.yaml');
      writeFileSync(policyFile, readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8')
        .replace(/system_share_pct:\s*\d+/u, 'system_share_pct: 100')
        .replace(/named:\s*none/u, 'named: docs tests policy desktop source')
        .replace(/left:\s*0/u, 'left: 100'));
      process.env.ELANOUS_LAND_TRAIN_POLICY = policyFile;
      const policy = parseLandTrainPolicy(loadLandTrainPolicyFile(policyFile));
      const listed = new Map<number, { number: number; head: string; base: string; draft: false; state: 'OPEN'; title: string; author: string; files: string[] }>();
      const deps = {
        stateRoot: state, listPrs: async () => [], prNow: async (n: number) => listed.get(n) ?? null,
        receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        reviewHold: () => ({ admit: true, via: 'sim' }), judHold: () => null, terra: () => null,
      } as unknown as LandDeps;
      const live = livePorts(policy, paths, () => {}, deps, { spacingMs: 0, now: Date.now, cooldownUntil: () => 0, wait: async () => {} });
      // The train's ordinary checks and PR admission are external evidence here. The screen gate and land door remain live product code.
      const productionFastCheck = live.fast!.check;
      const values = OpsValueStore.open(state)!;
      try { values.set('land-train.yaml#system_share_pct', 100, 'OP', 'sim', null, new Date().toISOString()); values.set('land-train.yaml#system_lands.left', 100, 'OP', 'sim', null, new Date().toISOString()); } finally { values.close(); }
      const ports = Object.assign(live, {
        fast: {
          cut: () => false,
          check: async (...args: Parameters<NonNullable<typeof live.fast>['check']>) => {
            const answer = await productionFastCheck(...args);
            // Let the two failing remote builds finish before the train reaches the landing door.
            if (args[2].some(c => c.pr === 1 || c.pr === 4)) {
              const file = join(state, 'land-rail', 'screen-builds.json');
              for (let i = 0; i < 200; i++) {
                const rows = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
                if (args[2].every(c => rows[c.pr]?.state !== 'running')) break;
                await Bun.sleep(10);
              }
            }
            return answer.verdict === 'green' || answer.verdict === 'red' ? answer : { ...answer, verdict: 'green' as const, detail: `outside machine unmeasured: ${answer.detail}` };
          },
          post: async () => undefined,
        },
        check: async () => ({ verdict: 'green' as const, detail: 'synthetic non-screen checks passed' }),
        verifyReceipt: async (c: Car) => ({ reviewRequired: false, head: c.head }),
        proofOnly: () => null,
        landsLeft: () => 100,
        systemSharePct: () => 100,
        unnamedKinds: () => [],
        headVerdict: () => 'green' as const,
      });
      ports.systemSharePct = () => 100;
      ports.unnamedKinds = () => [];
      ports.landsLeft = () => 100;
      ports.proofOnly = () => null;
      if (ports.systemSharePct?.(car(1, 'a'.repeat(40), [])) !== 100) return simWorldFailure('scene could not configure the shipped train land door', String(ports.systemSharePct?.(car(1, 'a'.repeat(40), []))));
      const run = async (pr: number, head: string, files: string[]) => {
        listed.set(pr, { number: pr, head, base: 'main', draft: false, state: 'OPEN', title: `screen ${pr}`, author: 'owner', files });
        return runLandTrain([car(pr, head, files)], ports, policy, { root: state });
      };
      const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Bun.sleep(100); };
      const resultOf = async (pr: number, head: string, files: string[]) => { if (pr === 2 || pr === 3 || pr === 6) writeFileSync(join(root, 'hold-build'), ''); const waiting = await run(pr, head, files); rmSync(join(root, 'hold-build'), { force: true }); await settle(); return { waiting, done: await run(pr, head, files) }; };
      const blockedWith = (runs: readonly Awaited<ReturnType<typeof run>>[], text: string) =>
        runs.some(r => [...r.refused, ...r.sentBack].some(x => x.why.includes(text)));
      const bad = await resultOf(1, broken, ['apps/pwa/page.tsx']);
      if (bad.waiting.landed.length || bad.done.landed.length || !blockedWith([bad.waiting, bad.done], 'Type error: invalid page export'))
        return simWorldFailure('broken page was not blocked with its owner error', JSON.stringify({ waiting: bad.waiting, done: bad.done }));
      const timed = await resultOf(2, timeout, ['apps/pwa/page.tsx']);
      if (!timed.done.landed.length || !existsSync(join(root, 'timed-out')))
        return simWorldFailure('timed-out build did not retry on another server and land', JSON.stringify({ result: timed.done, timedOutMarker: existsSync(join(root, 'timed-out')), builds: readFileSync(join(state, 'land-rail', 'screen-builds.json'), 'utf8') }));
      const timeoutHosts = existsSync(join(root, 'timeout-hosts')) ? readFileSync(join(root, 'timeout-hosts'), 'utf8').trim().split('\n') : [];
      if (timed.waiting.landed.length || timeoutHosts.join(',') !== 'screen-a,screen-b')
        return simWorldFailure('expected timeout build to wait and retry on screen-b after screen-a', JSON.stringify({ waiting: timed.waiting, hosts: timeoutHosts }));
      const alone = await resultOf(6, combined, ['apps/pwa/page.tsx']);
      if (alone.waiting.landed.length || !alone.done.landed.some(x => x.pr === 6))
        return simWorldFailure('expected second screen PR to build green alone after waiting', JSON.stringify(alone));
      const firstRun = await resultOf(3, first, ['apps/pwa/first.tsx']);
      if (firstRun.waiting.landed.length)
        return simWorldFailure('expected first screen PR to wait for its build before landing', JSON.stringify(firstRun.waiting));
      if (!firstRun.done.landed.length) return simWorldFailure('first screen PR did not land after a green merged-tree build', JSON.stringify(firstRun.done));
      git(repo, 'update-ref', 'refs/heads/main', first); git(repo, 'update-ref', 'refs/remotes/origin/main', first);
      const together = await resultOf(4, combined, ['apps/pwa/page.tsx']);
      if (together.waiting.landed.length || together.done.landed.length || !blockedWith([together.waiting, together.done], 'Type error: combined screen export'))
        return simWorldFailure('second screen PR was not stopped after the merged-tree build failed', JSON.stringify({ waiting: together.waiting, done: together.done }));
      const other = await run(5, unrelated, ['docs/unrelated.md']);
      const builds = JSON.parse(readFileSync(join(state, 'land-rail', 'screen-builds.json'), 'utf8')) as Record<string, unknown>;
      if (!other.landed.some(x => x.pr === 5) || other.sentBack.length || other.refused.length || '5' in builds)
        return simWorldFailure('unrelated PR started or waited for a web build', JSON.stringify({ other, screenBuildRow: builds['5'] ?? null }));
      ctx.recorder.event('screen-gate', { trainLandings: 5, blocked: [1, 4], retriedOnAnotherServer: true, noScreenBuild: 5 });
      return { ok: true };
    } finally {
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      if (previousPolicy === undefined) delete process.env.ELANOUS_LAND_TRAIN_POLICY; else process.env.ELANOUS_LAND_TRAIN_POLICY = previousPolicy;
      if (previousFactsLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previousFactsLedger;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
