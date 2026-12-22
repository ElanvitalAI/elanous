import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { executeDetachedEnvelopeLocally, makePullReceiptUpload, type PregatePullEnvelope } from '../../../kit/gate-desk/pull.js';
import { spotReceiptReady, spotReceiptRoom } from '../../../kit/host-readiness/receipt-roundtrip.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { prepareRemoteRun, type GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { SpotResult } from '../../../kit/compute-grant/spot-hq.js';

test('spot receipt round trip: three queued cheap-checks survive moving main; failed probe receives no pregate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-roundtrip-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    mkdirSync(join(repo, 'apps/pwa'), { recursive: true });
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', ...args], { cwd: repo });
      if (r.exitCode) throw Error(r.stderr.toString());
      return r.stdout.toString().trim();
    };
    const put = (p: string, text: string) => writeFileSync(join(repo, p), text);
    const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
    put('package.json', '{"name":"receipt-scene","version":"1.0.0"}');
    put('apps/pwa/package.json', '{"name":"receipt-pwa","version":"1.0.0"}');
    put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS')");
    // Synthetic checkout supplies the policy's test patterns; the production cheap-check executes them.
    const { loadPregateRatchet } = await import('../../../kit/gate-desk/live.js');
    for (const pattern of loadPregateRatchet()!.tests) {
      const path = pattern.replaceAll('*', 'fixture');
      mkdirSync(join(repo, path, '..'), { recursive: true });
      put(path, "import {test,expect} from 'bun:test'; test('canary',()=>expect(1).toBe(1));");
    }
    const main = commit();
    put('candidate.txt', 'candidate'); const head = commit();
    git('checkout', '-q', '--detach', main);
    put('advanced.txt', 'main moved while queued'); const advanced = commit();
    git('update-ref', 'refs/remotes/origin/main', advanced);
    const host = randomUUID(), failedHost = randomUUID();
    const fact: HostFact = { host, preemptible: true, tags: ['billing:spot'], registryHealthRevision: 1,
      roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 0, ncpu: null, note: null, source: 'ledger' };
    const failedFact = { ...fact, host: failedHost };
    const runner: GateRemoteRunner = {
      local: () => ({ rc: 0, stdout: advanced, stderr: '' }),
      ssh: () => { throw Error('Outbound-only worker must not require inbound SSH'); },
    };
    const pending: Array<{ envelope: PregatePullEnvelope; main: string }> = [];
    const results = new Map<string, SpotResult>();
    const gateway = {
      enqueue: (_repo: string, input: { id: string; steps: unknown[] }, pinned: string) => {
        pending.push({ envelope: input.steps[0] as PregatePullEnvelope, main: pinned });
      },
      result: (id: string) => results.get(id) ?? { result: null, expired: false } as SpotResult,
    };
    const opts = { pregateBoundary: { seatState: root, runner, gateway } };
    const store = liveDeskStore(root), kinds = loadJobKinds();
    let now = Date.now();
    const probe = (_root: string, f: HostFact) => spotReceiptReady(root, f, now, opts, main);
    const facts = new Map([[host, fact], [failedHost, failedFact]]);
    const room = () => spotReceiptRoom([{ host, free: 1 }, { host: failedHost, free: 1 }], facts, root, now, probe);
    expect(room()).toEqual([]);
    async function deliver(broken = false) {
      const item = pending.shift()!, env = item.envelope;
      let script = env.script;
      if (env.host !== failedHost && !env.jobKey.startsWith('receipt-probe-')) {
        // Virtualize only worker filesystem roots, preserving the generated command and pinned refs.
        const mirror = join(root, env.id);
        git('clone', '--bare', '-q', repo, mirror);
        for (const sha of [head, main, advanced]) {
          const r = Bun.spawnSync(['git', '-C', mirror, 'update-ref', 'refs/elanous/gate/' + sha, sha]);
          expect(r.exitCode).toBe(0);
        }
        script = script.replaceAll('"$HOME"/\'.cache/elanous/spot/' + env.id + "'", "'" + mirror + "'")
          .replaceAll('/var/tmp', root).replaceAll('/tmp/elanous-gate-remote-slots', join(root, 'slots'));
      }
      const executed = await executeDetachedEnvelopeLocally({ ...env, script }, { stateDir: root });
      const upload = makePullReceiptUpload(env, { ...executed, stdout: broken ? '' : executed.stdout });
      results.set(env.id, { result: { receipt: upload, seat: host }, expired: false } as SpotResult);
      executed.markCollectedLocal();
      return item;
    }
    await deliver(); await deliver(true);
    expect(room().map(r => r.host)).toEqual([host]);
    // 출처: board contract requires 3/3 spot canaries.
    for (const pr of [1, 2, 3]) {
      const { job } = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head, main } }, now);
      const dispatched = dispatchOnce(store, kinds, { nowMs: now, runnerHost: host, alive: () => true, kill() {},
        room: lane => lane === 'cheap-check' ? room() : [], launch: () => process.pid });
      expect(dispatched.launched.map(j => j.host)).toEqual([host]);
      runJobOnce(root, job.key, () => now, opts);
      const sent = await deliver();
      const done = runJobOnce(root, job.key, () => now, opts)!;
      expect(done.result?.rc).toBe(0);
      expect(sent.main).toBe(main);
      const receipt = JSON.parse(readFileSync(done.result!.receiptPath!, 'utf8'));
      expect(receipt).toMatchObject({ head, main, verdict: 'GREEN', failures: [], attempt: done.attempt });
    }
    // A new incarnation cannot inherit the previous worker's passing receipt.
    facts.set(host, { ...fact, registryHealthRevision: 2 });
    expect(room()).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // 출처: pregate-light.yaml ratchet.per_test_timeout_sec


test('SSH/pull preparation transfers the pinned comparison commit instead of current main', () => {
  const pinned = 'a'.repeat(40), moved = 'b'.repeat(40), head = 'c'.repeat(40);
  const refs: string[] = [];
  const runner: GateRemoteRunner = {
    local: (_cmd, args) => {
      if (args[0] === 'cat-file') return { rc: 0, stdout: 'commit', stderr: '' };
      if (args[0] === 'rev-parse') { refs.push(args.at(-1)!); return { rc: 0, stdout: args.at(-1)!.startsWith(pinned) ? pinned : moved, stderr: '' }; }
      return { rc: 0, stdout: '', stderr: '' };
    },
    ssh: () => ({ rc: 0, stdout: '', stderr: '' }),
  };
  const prepared = prepareRemoteRun({ repo: '.', host: randomUUID(), mirror: '~/mirror/repo.git',
    commit: head, mainCommit: pinned, argv: ['true'] }, runner, true);
  expect(prepared.kind).toBe('prepared');
  if (prepared.kind !== 'prepared') throw Error(prepared.reason);
  expect(refs).not.toContain('origin/main^{commit}');
  expect(prepared.script).toContain('git update-ref refs/remotes/origin/main ' + pinned);
  expect(prepared.script).toContain('refs/elanous/gate/' + pinned + ':refs/elanous/gate/' + pinned);
});
