// REVIEW-OVERLAP-FROM-SENDER (12-23 16:22 KST): a review sent to a server read the files of all 900 open PRs there, page by page, and emptied
// GitHub's second hourly REST counter (5000). The sender's real seed and the receiver's real reader run here over two state roots.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sharedPrFacts } from '../../../agent-substrate/review-context-pack.js';
import { livePlacementDeps } from '../../../agent-substrate/review-placement.js';
import { ghGovernorPolicyPath, liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { snapshotPath, snapshotSlug } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-OVERLAP-FROM-SENDER',
  title: 'A review on a server gets the overlapping open PRs from the host that sent it and asks GitHub for no list',
  async run(ctx) {
    const keys = ['ELANOUS_REVIEW_PLACED', 'ELANOUS_REVIEW_OUTBOX', 'ELN_GH_REAL'] as const;
    const before = keys.map(k => process.env[k]);
    try {
      const hq = join(ctx.universeRoot, 'hq'), server = join(ctx.universeRoot, 'server'), outbox = join(ctx.universeRoot, 'outbox'), gh = join(ctx.universeRoot, 'gh');
      for (const dir of [hq, server, outbox]) mkdirSync(dir, { recursive: true });
      writeFileSync(gh, '#!/bin/sh\nexit 1\n'); chmodSync(gh, 0o755); process.env.ELN_GH_REAL = gh;
      const cwd = process.cwd(), now = Date.now(), list = snapshotPath(hq, { slug: snapshotSlug({ slug: null, cwd }), cwd });
      const pr = (number: number, ...files: string[]) => ({ number, headRefOid: String(number).padEnd(40, 'a'), title: `PR ${number}`, files: files.map(path => ({ path })) });
      mkdirSync(dirname(list), { recursive: true });
      writeFileSync(list, JSON.stringify({ v: 1, slug: snapshotSlug({ slug: null, cwd }), fetchedAt: now - 60_000, by: 1,
        prs: [pr(42, 'src/a.ts', 'src/b.ts'), pr(71, 'src/b.ts', 'src/other.ts'), pr(72, 'src/far.ts')], skipped: [{ number: 73, head: 'c'.repeat(40), why: 'files-unreadable' }] }));

      const seed = await livePlacementDeps(hq).seedOutbox([42]);
      assert.ok(seed, 'the sender has a list to send');
      assert.equal(spawnSync('tar', ['-C', outbox, '-xf', '-'], { input: seed }).status, 0);

      let asked = 0;
      const read = (at = now) => sharedPrFacts(cwd, () => { asked++; return { ok: false, exitCode: 1, stdout: '', stderr: 'HTTP 502' }; },
        { stateRoot: server, now: () => at, policy: liveGhGovernorPolicy(ghGovernorPolicyPath())!, sleep: () => {} }).open;
      process.env.ELANOUS_REVIEW_PLACED = '1'; process.env.ELANOUS_REVIEW_OUTBOX = outbox;
      assert.deepEqual(read(), { rows: [{ number: 42, title: 'PR 42', files: ['src/a.ts', 'src/b.ts'] }, { number: 71, title: 'PR 71', files: ['src/b.ts'] }], missing: 1, at: new Date(now - 60_000).toISOString() });
      assert.ok('why' in read(now + 24 * 3600_000), 'an old list is not used');
      rmSync(join(outbox, 'open-prs.json'));
      assert.ok('why' in read(), 'no list from the sender: not measured');
      assert.equal(asked, 0, 'the server asked GitHub for no list');
      delete process.env.ELANOUS_REVIEW_PLACED; delete process.env.ELANOUS_REVIEW_OUTBOX;
      read(); assert.ok(asked > 0, 'a review that nobody sent still reads the list by itself');
      ctx.recorder.event('overlap-from-sender', { rows: 2 });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'overlap from the sender', diff: String(error).replaceAll('\n', ' ') }; }
    finally { keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; }); }
  },
}];
