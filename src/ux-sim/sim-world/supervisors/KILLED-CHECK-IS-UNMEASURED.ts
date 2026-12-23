import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, isInfraOutcome, requeueBusy, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot, loadJobKinds, loadPregateRatchet, runJobOnce, runPregateLightJob, type PregateLightRemoteResult } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

const id = 'KILLED-CHECK-IS-UNMEASURED';
const HEAD = 'b'.repeat(40);
const wrap = (rc: number, payload: unknown): PregateLightRemoteResult => ({
  kind: 'done',
  rc,
  stderr: '',
  stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A server that kills ratchets (137) or two steps is unmeasured and retried on another host; two >=16GB kills turn RED',
  async run(ctx) {
    const pack = new URL(`../../worlds/packs/supervisors/${id}.yaml`, import.meta.url);
    const { fixture } = Bun.YAML.parse(readFileSync(pack, 'utf8')) as { fixture: { hosts: [string, string, string] } };
    const [hostOom, hostHealthy, hostSmall] = fixture.hosts;
    const root = mkdtempSync(join(ctx.universeRoot, 'killed-check-'));
    try {
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      let nowMs = Date.parse('2026-12-23T01:00:00Z');
      const kinds = loadJobKinds();
      const policy = loadPregateRatchet();
      const store = fileDeskStore(deskRoot(stateRoot), () => nowMs);
      const base = { runnerHost: 'controller', alive: () => true, kill: () => {}, launch: () => process.pid };
      const execWith = (remote: PregateLightRemoteResult) => ({
        execPregateLight: (j: Parameters<typeof runPregateLightJob>[0]) => runPregateLightJob(j, {
          stateRoot, seatState, timeoutMs: 60_000, now: () => nowMs, ratchet: policy,
          ensureCommit: () => ({ ok: true }), runRemote: () => remote,
        }),
      });

      // 1. Server kills ratchets with exit 137 on host-oom -> unmeasured, no RED, desk requeues to host-healthy -> GREEN.
      const sub1 = submit(store, kinds, { kind: 'pregate-light', by: id, params: { pr: '51652', head: HEAD } }, nowMs);
      const d1 = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: hostOom, free: 1, memAvailGb: 32 }] });
      assert.deepEqual(d1.launched.map((l) => l.host), [hostOom]);

      const killed137 = wrap(137, {
        head: HEAD, grade: 'L2', focused: ['src/a.test.ts'], focusedRaw: '2 pass\n 0 fail\n',
        steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }, { name: 'ratchet', exit: 137, sec: 18 }],
        failure: 'ratchet', failureTail: '',
      });
      const r1 = runJobOnce(stateRoot, sub1.job.key, () => nowMs, execWith(killed137));
      assert.equal(r1?.status, 'failed');
      assert.equal(r1?.result?.rc, null);
      assert(r1 && isInfraOutcome(r1));
      assert.equal(existsSync(join(seatState, 'RES', 'evidence', 'PREGATE-RED', `51652-${HEAD.slice(0, 12)}-${hostOom}`)), false);

      nowMs += 30_000;
      const d2 = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: hostOom, free: 1, memAvailGb: 32 }, { host: hostHealthy, free: 1, memAvailGb: 32 }] });
      assert.deepEqual(d2.infraRequeued?.map((r) => r.avoid), [hostOom]);
      assert.deepEqual(d2.launched.map((l) => l.host), [hostHealthy]);

      const green = wrap(0, {
        head: HEAD, grade: 'L2', focused: ['src/a.test.ts'], focusedRaw: '2 pass\n 0 fail\n',
        steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }, { name: 'ratchet', exit: 0 }],
        failure: null,
      });
      const r2 = runJobOnce(stateRoot, sub1.job.key, () => nowMs, execWith(green));
      assert.equal(r2?.status, 'done');
      assert.equal(r2?.result?.rc, 0);
      assert.equal(existsSync(join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `51652-${HEAD.slice(0, 12)}-${hostHealthy}`, 'receipt.json')), true);

      // 2. Two killed steps (changed-tsc + ratchet = 137) on <16GB host does not count toward 2-host >=16GB cap; two >=16GB hosts turn RED.
      const HEAD2 = 'c'.repeat(40);
      const sub2 = submit(store, kinds, { kind: 'pregate-light', by: id, params: { pr: '51653', head: HEAD2 } }, nowMs);
      const twoKilled = wrap(137, {
        head: HEAD2, grade: 'L2', focused: ['src/b.test.ts'], focusedRaw: '1 pass\n 0 fail\n',
        steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 137 }, { name: 'ratchet', exit: 137, sec: 11 }],
        failure: 'changed-tsc', failureTail: '',
      });
      dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: hostSmall, free: 1, memAvailGb: 8 }] });
      const s1 = runJobOnce(stateRoot, sub2.job.key, () => nowMs, execWith(twoKilled));
      assert.equal(s1?.status, 'failed');
      assert.equal(s1?.result?.rc, null);

      nowMs += 30_000;
      dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: hostSmall, free: 1, memAvailGb: 8 }, { host: hostOom, free: 1, memAvailGb: 32 }] });
      const s2 = runJobOnce(stateRoot, sub2.job.key, () => nowMs, execWith(twoKilled));
      assert.equal(s2?.status, 'failed');
      assert.equal(s2?.result?.rc, null);

      nowMs += 30_000;
      dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: hostSmall, free: 1, memAvailGb: 8 }, { host: hostOom, free: 1, memAvailGb: 32 }, { host: hostHealthy, free: 1, memAvailGb: 24 }] });
      const s3 = runJobOnce(stateRoot, sub2.job.key, () => nowMs, execWith(twoKilled));
      assert.equal(s3?.status, 'done');
      assert.equal(s3?.result?.rc, 1);
      assert(s3?.result?.outTail?.includes(`killed on two hosts with >= 16 GB free (${hostOom}, ${hostHealthy})`));
      assert.equal(existsSync(join(seatState, 'RES', 'evidence', 'PREGATE-RED', `51653-${HEAD2.slice(0, 12)}-${hostHealthy}`, 'receipt.json')), true);

      // 3. requeueBusy clears prior hostMemGb so an unmeasured host does not inherit >= 16 GB free and count toward RED.
      const HEAD3 = 'd'.repeat(40);
      const sub3 = submit(store, kinds, { kind: 'pregate-light', by: id, params: { pr: '51654', head: HEAD3 } }, nowMs);
      const d3a = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: hostOom, free: 1, memAvailGb: 32 }] });
      assert.deepEqual(d3a.launched.map((l) => l.host), [hostOom]);
      requeueBusy(store, sub3.job.key, 1, 'busy', nowMs + 1_000);
      assert.equal(store.read(sub3.job.key)?.hostMemGb, undefined);

      nowMs += 30_000;
      const d3b = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: hostSmall, free: 1 }] });
      assert.deepEqual(d3b.launched.map((l) => l.host), [hostSmall]);
      const t1 = runJobOnce(stateRoot, sub3.job.key, () => nowMs, execWith(killed137));
      assert.equal(t1?.status, 'failed');
      assert.equal(t1?.result?.rc, null);
      assert.equal(t1?.killedMemHosts, undefined);

      nowMs += 30_000;
      const d3c = dispatchOnce(store, kinds, { ...base, nowMs, room: () => [{ host: hostSmall, free: 1 }, { host: hostHealthy, free: 1, memAvailGb: 32 }] });
      assert.deepEqual(d3c.launched.map((l) => l.host), [hostHealthy]);
      const t2 = runJobOnce(stateRoot, sub3.job.key, () => nowMs, execWith(killed137));
      assert.equal(t2?.status, 'failed');
      assert.equal(t2?.result?.rc, null);

      ctx.recorder.event('done-when', { pass: true, reason: 'killed check unmeasured on retry, RED after 2 >=16GB kills' });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
