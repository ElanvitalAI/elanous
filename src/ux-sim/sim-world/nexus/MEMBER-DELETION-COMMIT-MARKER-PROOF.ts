import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createMemberConnectEntry } from '../../../nexus/members/member-connect-entry-api.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import type { SimWorldScenario } from '../types.js';

interface ProofPack {
  readonly proof: {
    readonly memberSub: string;
    readonly frozenAt: string;
    readonly apiOrigin: string;
    readonly webOrigin: string;
    readonly verifierLength: number;
    readonly stateLength: number;
    readonly pollSecretLength: number;
    readonly childWaitMs: number;
    readonly childSpinMs: number;
    readonly sqliteFile: string;
    readonly eventLog: string;
    readonly commitMarker: string;
    readonly readyMarker: string;
    readonly goMarker: string;
    readonly attemptMarker: string;
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBER-DELETION-COMMIT-MARKER-PROOF',
  title: 'Poll response follows the child DELETE commit marker',
  async run(ctx) {
    const pack = parse(readFileSync(
      new URL('../../worlds/packs/nexus/MEMBER-DELETION-COMMIT-MARKER-PROOF.yaml', import.meta.url), 'utf8',
    )) as ProofPack;
    const proof = pack.proof;
    const at = Date.parse(proof.frozenAt);
    const verifier = 'v'.repeat(proof.verifierLength);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = 's'.repeat(proof.stateLength);
    const pollSecret = 'p'.repeat(proof.pollSecretLength);
    const path = join(ctx.universeRoot, proof.sqliteFile);
    const store = createMemberStore({ path, now: () => at });
    try {
      const member = store.register(
        { sub: proof.memberSub, email: `${proof.memberSub}@example.test`, emailVerified: true, name: proof.memberSub },
        { consents: { privacy: 'v1', terms: 'v1' } },
        new Date(at).toISOString(),
      );
      const eventLog = join(ctx.universeRoot, proof.eventLog);
      const committed = join(ctx.universeRoot, proof.commitMarker);
      const ready = join(ctx.universeRoot, proof.readyMarker);
      const go = join(ctx.universeRoot, proof.goMarker);
      const attempting = join(ctx.universeRoot, proof.attemptMarker);
      const guarded = {
        ...store,
        withActiveForAuth: <T>(memberId: string, effect: () => T) => store.withActiveForAuth(memberId, () => {
          appendFileSync(eventLog, 'decision-lock-entered\n');
          writeFileSync(go, 'go');
          const deadline = Date.now() + proof.childWaitMs;
          while (!existsSync(attempting) && Date.now() < deadline) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, proof.childSpinMs);
          }
          if (!existsSync(attempting)) throw new Error('deletion child did not attempt');
          const value = effect();
          assert.equal(existsSync(committed), false, 'DELETE commit marker appeared before the response left the write lock');
          appendFileSync(eventLog, 'decision-response-committed\n');
          return value;
        }),
      };
      const entry = createMemberConnectEntry({
        origin: proof.apiOrigin,
        now: () => at,
        memberForRequest: () => member.id,
        store: guarded,
      });
      const started = await entry.handle(new Request(`${proof.apiOrigin}/v1/members/connect/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ state, codeChallenge: challenge, pollSecret }),
      }));
      const { id, approvalUrl, userCode } = await started!.json() as { id: string; approvalUrl: string; userCode: string };
      const page = await entry.handle(new Request(approvalUrl));
      const csrf = /name="csrf" value="([^"]+)"/.exec(await page!.text())![1]!;
      const approved = await entry.handle(new Request(approvalUrl, {
        method: 'POST',
        headers: { origin: proof.apiOrigin },
        body: new URLSearchParams({ csrf, userCode }).toString(),
      }));
      assert.equal(approved?.status, 200);

      const resolvedChild = new URL('../../../nexus/members/member-connect-deletion-child.ts', import.meta.url).pathname;
      const child = Bun.spawn({
        cmd: [process.execPath, resolvedChild, path, member.session.token, ready, go, attempting, committed, eventLog, String(at)],
        stdout: 'ignore',
        stderr: 'pipe',
      });
      const readyDeadline = Date.now() + proof.childWaitMs;
      while (!existsSync(ready) && Date.now() < readyDeadline) await Bun.sleep(proof.childSpinMs);
      assert.equal(existsSync(ready), true);

      const delivered = await entry.handle(new Request(`${proof.apiOrigin}/v1/members/connect/poll?id=${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pollSecret }),
      }));
      assert.equal(delivered?.status, 200);
      const body = await delivered!.json() as { code?: string };
      assert.equal(typeof body.code, 'string');
      const responseAtNs = delivered!.headers.get('x-member-connect-response-at-ns');
      assert.ok(responseAtNs, 'code response was not stamped while the write lock was held');
      assert.equal(await child.exited, 0);
      const commitDeadline = Date.now() + proof.childWaitMs;
      while (!existsSync(committed) && Date.now() < commitDeadline) await Bun.sleep(proof.childSpinMs);
      assert.equal(existsSync(committed), true, 'child DELETE commit-complete marker was not written');
      const marker = JSON.parse(readFileSync(committed, 'utf8')) as { committed: boolean; deleted: boolean; atNs: string };
      assert.equal(marker.committed, true);
      assert.equal(marker.deleted, true);
      assert.ok(marker.atNs, 'child DELETE commit-complete marker has no timestamp');
      const events = readFileSync(eventLog, 'utf8').trim().split('\n');
      assert.deepEqual(events, [
        'decision-lock-entered',
        'delete-attempt',
        'decision-response-committed',
        'delete-committed',
      ]);
      assert.equal(store.activeForAuth(member.id), false);

      const outside = await entry.handle(new Request(`${proof.apiOrigin}/v1/members/connect/poll?id=${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pollSecret: 'q'.repeat(proof.pollSecretLength) }),
      }));
      assert.equal(outside?.status, 404);
      const foreign = await entry.handle(new Request(`${proof.webOrigin}/v1/members/profile`));
      assert.equal(foreign, undefined);

      ctx.recorder.event('member-deletion.commit-marker', {
        responseBeforeCommit: true,
        outsideUnchanged: true,
        childPathUsed: resolvedChild.endsWith('member-connect-deletion-child.ts'),
      });
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
