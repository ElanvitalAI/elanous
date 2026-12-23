import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchRatchet, loadLandChecksPolicy, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import { finishShard, sh, type LivePaths } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const CELL = 'GOAL-RATCHET-WALL-HOST-LOAD-PROOF';
const worker = resolve(import.meta.dir, '../../../../seat-state/OP/tools/enqueue-ratchet-remote.sh');

// Each HOME is a gate host. Replace the mirror, dependency install and test payload,
// keeping the worker's actual lock, timeout arguments, cleanup and verdict protocol.
export function gate(home: string) {
  const bin = join(home, '.bun/bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, 'source/elanous-agent'), { recursive: true });
  const shim = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/bash\n' + body, { mode: 0o755 });
  shim('git', `if [[ "$1 $2" == "worktree add" ]]; then
    mkdir -p "$5/scripts/ratchets" "$5/graphs/policies"
    touch "$5/scripts/ratchets/always-ratchets.ts" "$5/graphs/policies/always-ratchets.yaml"
  fi`);
  shim('bun', 'case "$2" in --list) echo sample.test.ts;; --per-test-timeout-ms) echo 1000;; esac');
  shim('timeout', `if [[ "$*" == *test:deterministic* ]]; then
    echo "$3" >> "$HOME/walls"
    if [[ "$HOLD" == yes ]]; then
      for i in {1..200}; do [[ -e "$HOME/release" ]] && exit 0; sleep .05; done
      exit 124
    fi
  fi`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Concurrent train ratchets skip full slots, contend on one gate and use the policy wall on the next',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'ratchet-'));
    const policy = loadLandChecksPolicy();
    const slots = policy.slots!;
    const [full, first, next] = ['full', 'first', 'next'] as const;
    const home = (host: string) => join(root, host);
    const walls = (host: string) => existsSync(join(home(host), 'walls')) ? readFileSync(join(home(host), 'walls'), 'utf8').trim() : '';
    const light = join(root, 'graphs/policies/pregate-light.yaml');
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    const changeWall = (sec: number) => writeFileSync(light, `ratchet:\n  timeout_sec: ${sec}\n`);
    gate(home(first)); gate(home(next));
    const head = 'a'.repeat(40), main = 'b'.repeat(40);
    const held = Bun.spawn(['bash', worker, '1', head, main, join(root, 'first.bundle'), '131',
      String(slots.ratchetPerHost), String(slots.ratchetInstallSec)], {
      env: { HOME: home(first), HOLD: 'yes', RATCHET_SSH_BUDGET_SEC: String(policy.timeoutSec.isolation) },
      stdout: 'pipe', stderr: 'pipe',
    });
    try {
      for (let i = 0; i < 200 && !existsSync(join(home(first), 'walls')) && held.exitCode === null; i++) await Bun.sleep(20);
      if (!existsSync(join(home(first), 'walls'))) return simWorldFailure('first worker never entered suite');
      const tried: string[] = [];
      const io: RemoteIo = {
        createBundle: () => root, removeLocal() {}, copy: () => true, now: Date.now,
        probe: host => ({ status: 0, stdout: `134217728 ${host === full ? 1 : 134217728} 0 0` }),
        ssh(host, args, script) {
          tried.push(host);
          const run = Bun.spawnSync(['bash', script, ...args.slice(0, 3), join(root, 'second.bundle'), ...args.slice(5)], {
            env: { HOME: home(host), RATCHET_SSH_BUDGET_SEC: String(policy.timeoutSec.isolation) },
          });
          return { status: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
        },
      };
      const request = { pr: '2', head, main, repo: root, worker, hosts: [full, first, next] };
      changeWall(137);
      const second = dispatchRatchet(request, io, policy, root);
      writeFileSync(join(home(first), 'release'), '');
      const owner = await held.exited;
      changeWall(149);
      const after = dispatchRatchet({ ...request, hosts: [first] }, io, policy, root);

      // 48303#1: caller's remaining SSH budget bounds the worker even when the remote mirror policy is larger
      // and SSH handshake takes time (without relying on remote clock skew).
      const budgetHost = 'budget';
      gate(home(budgetHost));
      mkdirSync(join(home(budgetHost), 'source/elanous-agent/graphs/policies'), { recursive: true });
      writeFileSync(join(home(budgetHost), 'source/elanous-agent/graphs/policies/land-checks-remote.yaml'), 'timeout_sec:\n  isolation: 900\n');
      const fakeBin = join(root, 'fake-ssh');
      mkdirSync(fakeBin, { recursive: true });
      writeFileSync(join(fakeBin, 'ssh'), `#!/bin/bash
sleep 2
cmd="\${@: -1}"
exec env HOME=${JSON.stringify(home(budgetHost))} PATH=${JSON.stringify(join(home(budgetHost), '.bun/bin') + ':' + (process.env.PATH ?? ''))} bash -c "$cmd"
`, { mode: 0o755 });
      const landChecksPath = resolve(import.meta.dir, '../../../land-graph/land-checks-remote.ts');
      const budgetRun = Bun.spawnSync([process.execPath, '-e', `
        import { dispatchRatchet, liveRemoteIo, loadLandChecksPolicy } from ${JSON.stringify(landChecksPath)};
        const policy = { ...loadLandChecksPolicy(), timeoutSec: { tsc: 600, isolation: 151 } };
        const live = liveRemoteIo(policy, 'op-ratchet-preflight');
        const rc = dispatchRatchet({ pr: '3', head: ${JSON.stringify(head)}, main: ${JSON.stringify(main)}, repo: ${JSON.stringify(root)}, worker: ${JSON.stringify(worker)}, hosts: ['budget'] }, {
          createBundle: () => ${JSON.stringify(root)}, removeLocal() {}, copy: () => true, now: Date.now,
          probe: () => ({ status: 0, stdout: '134217728 134217728 0 0' }),
          ssh: live.ssh,
        }, policy, ${JSON.stringify(root)});
        process.exit(rc);
      `], { env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` } });
      const budgetOut = budgetRun.stdout.toString();
      const budgetOk = budgetRun.exitCode === 2
        && budgetOut.includes('RATCHET_PREFLIGHT result=unmeasured reason=no-install-budget-left')
        && walls(budgetHost) === '';

      // 48303#2: train timeout during fallback after skipping a full host records the active host, not chosen.
      const ledgerFile = join(root, 'attempts');
      const timeoutRun = await sh(process.execPath, ['-e', `
        import { dispatchRatchet, loadLandChecksPolicy } from ${JSON.stringify(landChecksPath)};
        dispatchRatchet({ hosts: [${JSON.stringify(first)}, ${JSON.stringify(next)}], head: ${JSON.stringify(head)}, main: ${JSON.stringify(main)}, pr: '7', repo: ${JSON.stringify(root)}, worker: ${JSON.stringify(worker)} }, {
          createBundle: () => 'bundle', removeLocal() {}, now: Date.now, copy: () => true,
          probe: h => ({ status: 0, stdout: '134217728 ' + (h === ${JSON.stringify(first)} ? 1 : 134217728) + ' 0 0' }),
          ssh() { console.error('entered-ssh'); Bun.sleepSync(30000); return { status: 0, stdout: '', stderr: '' }; },
        }, loadLandChecksPolicy(), ${JSON.stringify(root)});
      `], { timeoutMs: 1500 });
      const shardResult = finishShard({ tools: root, repo: root, ledgerFile } as LivePaths, 'ratchet', { host: first, spot: true }, first, [], false, 1500, 2, timeoutRun);
      const ledgerRow = existsSync(ledgerFile) ? JSON.parse(readFileSync(ledgerFile, 'utf8').trim()) : null;
      const fallbackOk = timeoutRun.rc === 124 && timeoutRun.out.includes('entered-ssh')
        && shardResult.verdict === 'unmeasured' && shardResult.measuredHost === next
        && ledgerRow?.host === next && ledgerRow?.verdict === 'unmeasured' && ledgerRow?.rc === 124;

      const observed = { owner, second, after, tried, first: walls(first), next: walls(next), budgetOk, budgetRc: budgetRun.exitCode, budgetOut, fallbackOk, shardResult, ledgerRow };
      ctx.recorder.event('train.ratchet', observed);
      return owner === 0 && second === 0 && after === 0 && tried.join() === [first, next, first].join()
        && observed.first === '131\n149' && observed.next === '137' && budgetOk && fallbackOk
        ? { ok: true } : simWorldFailure(JSON.stringify(observed), 'placement or wall mismatch');
    } finally {
      writeFileSync(join(home(first), 'release'), '');
      await held.exited;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
