import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { workerFixture } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import { capacityRefusalStreaks } from '../../../kit/capacity-door/live.js';
import { decideCapacity, parseCapacityPolicy, type CapRow, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { laneRoomByHost } from '../../../kit/gate-desk/live.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe, probeScript } from '../../../kit/host-readiness/index.js';
import { eligibility, PURPOSE_ROLE } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { catchupArg, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const read = (path: string) => readFileSync(path, 'utf8');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-SPOT-CANDIDATE-ZERO-PROOF',
  title: 'Native readiness holds a spot until catch-up restores pregate room',
  async run(ctx) {
    const home = realpathSync(ctx.universeRoot);
    const bin = join(home, '.bun/bin');
    mkdirSync(bin, { recursive: true });
    const seatState = join(home, 'elanous-hq', 'seat-state');
    mkdirSync(join(seatState, 'bin'), { recursive: true });
    workerFixture(seatState);
    const policy = parseCapacityPolicy(read(join(root, 'graphs/policies/job-kinds.yaml')));
    const gate = loadReadinessPolicy();
    const offer = catchupArg(loadSpotPolicy(), null);
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', HOME: home, PATH: bin + ':' + process.env.PATH, REAL_BUN: process.execPath,
      BUN_INSTALL_CACHE_DIR: join(home, 'cache'), ELANOUS_CLOUD_CLI_DIR: bin };
    const host = 'spot-sim-' + ctx.seed;
    const dirs = gate.repoPaths.slice(0, 2).map(p => join(home, p));
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
    for (const dir of dirs) {
      mkdirSync(join(dir, 'node_modules'), { recursive: true });
      writeFileSync(join(dir, 'package.json'), '{"name":"worker","version":"1.0.0"}\n');
      writeFileSync(join(dir, '.gitignore'), 'node_modules/\n');
      writeFileSync(join(dir, 'bun.lock'), JSON.stringify({ lockfileVersion: 1, workspaces: { '': { name: 'worker' } }, packages: {} }));
      git(dir, 'init', '-q');
      git(dir, 'add', '.');
      git(dir, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'image');
    }
    // Substitute local packages for registry downloads. Bun still handles --no-save and --trust.
    for (const name of gate.native) {
      // A test runner may itself be inside a checkout with the optional packages. Block ancestor resolution.
      const ancestor = join(home, 'node_modules', name);
      mkdirSync(ancestor, { recursive: true });
      writeFileSync(join(ancestor, 'index.js'), 'throw Error("outside checkout")');
      const pkg = join(home, 'registry', name);
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version: '1.1.0', main: 'index.js' }));
      writeFileSync(join(pkg, 'index.js'), 'module.exports = true');
    }
    const shim = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/bash\nset -eu\n' + body, { mode: 0o755 });
    shim('ssh', `cmd="\${@: -1}"
case "$cmd" in
  "eln --version") echo "${'a'.repeat(40)}" ;;
  *"bun add"*) exec bash -c "$cmd" ;;
  "bash -s"|*"'fleet-repo'"*|*"git config --global"*) exit 0 ;;
  unshare*|'mkdir -p '*|*check_packages*|*spot/packages-missing*) exit 0 ;;
  *) exit 2 ;;
esac`);
    shim('bun', `if [ "\${1:-}" = "install" ]; then exit 0; fi
if [ "\${1:-}" != "add" ]; then exec "$REAL_BUN" "$@"; fi
echo "$PWD $*" >> "$HOME/calls"
[ "$FAIL_INSTALL" = no ] || exit 1
flags=("$1" "$2" "$3")
shift 3
pkgs=()
for spec; do pkgs+=("$HOME/registry/\${spec%@*}"); done
exec "$REAL_BUN" "\${flags[@]}" "\${pkgs[@]}"`);
    const onboard = (fail: boolean) => spawnSync('bash', [join(root, 'scripts/res/spot-actuator.sh'), 'version', host, JSON.stringify(offer)],
      { env: { ...env, FAIL_INSTALL: fail ? 'yes' : 'no' }, encoding: 'utf8' });
    const at = '2026-12-19T12:53:00Z';
    const lane = 'pregate';
    const measure = (): HostFact => {
      // Run the probe's checkout selection and node require calls. Other machine observations are fixed.
      const script = probeScript(gate).split('\n').filter(line => /^(R=|M=|if \[ -n "\$M" \] && command -v node )/.test(line)).join('\n');
      const probe = parseProbe(execFileSync('bash', ['-c', script], { env, encoding: 'utf8' }));
      const j = judgeReadiness({ ...probe, epoch: '1', tailnet: 'ok', bun: '1', node: 'v25.0.0', git: 'git',
        mem_total_kb: '33554432', disk_free_kb: '209715200',
        // The substitute packages load but open no terminal, so the terminal answer follows the real load result.
        pty_spawn: probe.native === 'ok' ? 'ok' : 'node-pty did not load',
        // What the pregate lane asks of a server besides the base checks.
        root_free_kb: '209715200', data_disk: 'ok', unheld: 'ok', tailnet_name: 'ok', gate_runtime: 'ok', gate_role: 'ok',
        gate_mirror: 'ok', gate_mirror_main: 'a'.repeat(40), gate_mirror_main_epoch: '1', gate_mirror_now: '1' }, gate, 0, null,
      { hqVersion: null, maxPatchLag: 0, mirrorMaxMainAgeS: 1 });
      return { host, state: 'active', roles: [PURPOSE_ROLE[lane]], preemptible: true, paid: true, paidApproved: true, hq: false, source: 'ledger',
        health: 'healthy', priority: 1, ncpu: policy.slotsPerHost, note: null, registryHealth: 'ready', bootPush: 'ok',
        readiness: { at, failed: j.failed, passed: j.passed, verdict: j.verdict, reason: j.checks.find(c => c.id === 'node_modules')!.value } };
    };
    const admitted = (f: HostFact) => eligibility(f, lane, undefined, undefined, Date.parse(at));
    const room = (f: HostFact) => laneRoomByHost([{ ...admitted(f), capacity: null, active: 0, load1: 0, ncpu: f.ncpu }],
      1, 1, () => policy.slotsPerHost, () => undefined);
    try {
      const held = measure();
      assert.match(held.readiness!.reason!, /native fail:node-pty,bufferutil/);
      assert.deepEqual(room(held), []);
      const retired: HostFact = { ...held, host: host + '-retired', state: 'retired' };
      const rows: CapRow[] = [];
      const cards: string[] = [];
      for (let n = 1; n <= 5; n++) {
        const req: RequestRow = { v: 1, type: 'request', id: String(n), at, kind: 'scale-up', by: 'desk', why: 'queued', lane,
          slots: 2, ttlMin: 10, expiresAt: '2026-12-19T13:03:00Z',
          reason: { queued: 30, oldestAgeMin: 10, estMin: 5, targetMin: 10, running: 0, room: 0, needSlots: 2 } };
        rows.push(req);
        const decide = (hosts: HostFact[], paidHostCounts?: Map<string, number>) => decideCapacity({ rows, nowMs: Date.parse(at), policy, candidates: [], leases: [], failures: [], planCapSlots: 4,
          spots: { hosts, roles: new Map([[lane, PURPOSE_ROLE[lane]]]), gate: { policy: gate, done: null } },
          paidHostCounts, spend: { estKrw: 0, capKrw: 10000, usdKrw: 1400 } },
        { requestLease: () => assert.fail(), releaseLease: () => assert.fail(), card: (key, detail) => { cards.push(key + ' ' + detail); return key; } });
        if (n === policy.refusalCardAfter) {
          // Replay the threshold request with only the stale failure before committing the mixed response.
          for (const counts of [undefined, new Map<string, number>(), new Map([[lane, 1]])]) {
            const stale = decide([retired], counts).responses[0]!;
            assert.equal(stale.refusalClass, 'no-spot-ready');
            assert.ok(!stale.why.includes(retired.host));
            if (!counts?.has(lane)) {
              assert.match(stale.why, /paid pool unknown/);
              assert.doesNotMatch(stale.why, /forwarded|deskAsk/);
            }
            assert.equal(cards.length, 0);
          }
        }
        const d = decide([retired, held], new Map([[lane, 1]]));
        assert.ok(d.responses[0]!.why.includes(host) && !d.responses[0]!.why.includes(retired.host));
        assert.match(d.responses[0]!.why, /^빈 후보 호스트 없음.*spot-held-readiness.*1 held.*node_modules.*native fail:/);
        assert.equal(cards.length, n < 3 ? 0 : 1);
        rows.push(...d.rows);
      }
      assert.deepEqual(capacityRefusalStreaks(rows, Date.parse(at), { count: 2, windowMin: 30 }), []);
      assert.ok(cards[0]!.includes(host) && cards[0]!.includes('node_modules'));
      assert.ok(!cards[0]!.includes(retired.host));
      const failed = onboard(true);
      assert.equal(failed.status, 1);
      for (const name of gate.native) assert.ok(failed.stderr.includes(name), failed.stderr);
      const result = onboard(false);
      assert.equal(result.status, 0, result.stderr);
      // The spot policy names each module with its exact version, and it must name every module that readiness asks for.
      assert.deepEqual(offer.nativePackages.map(p => p.split('@')[0]).sort(), [...gate.native].sort());
      const exact = (list: readonly string[]) => list.every(p => /^[^@]+@\d+\.\d+\.\d+(?:-[\w.]+)?$/u.test(p));
      assert.deepEqual([exact(offer.nativePackages), exact(['name']), exact(['name@^1.2.3']), exact(['name@latest'])], [true, false, false, false], offer.nativePackages.join(' '));
      const args = offer.nativePackages.join(' ');
      assert.deepEqual(read(join(home, 'calls')).trim().split('\n').slice(1), dirs.map(dir => dir + ' add --no-save --trust ' + args));
      for (const dir of dirs) {
        assert.equal(git(dir, 'status', '--porcelain'), '');
        for (const name of gate.native) execFileSync('node', ['-e', 'require(process.argv[1])', name], { cwd: dir, env });
      }
      const ready = measure();
      assert.deepEqual([ready.readiness!.verdict, ready.readiness!.failed], ['ready', []]);
      assert.equal(admitted(ready).ok, true, admitted(ready).why);
      assert.deepEqual(room(ready).map(h => [h.host, h.free]), [[host, policy.slotsPerHost]]);
      ctx.recorder.event('pregate-room', { cards: cards.length, host, room: room(ready) });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'spot readiness', diff: String(e).replaceAll('\n', ' ') }; }
  },
}];
