import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFeedPolicy, runDesktopFeedGraphNode } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import { TRIAL_NAME, trialCommit } from '../../../kit/customer-name-guard/trial-commit.fixture.js';
import type { SimWorldScenario } from '../types.js';

const GRAPH = join(import.meta.dir, '../../../../graphs/release/desktop-feed-publish.yaml');
const etag = '"feed"', folder = 'stable/mac-arm64/';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FEED-ROLLBACK-WITHOUT-COMMIT', title: 'A bad app version is taken back by hand also without its commit, and nothing new slips out that way',
  async run(ctx) {
    const policy = loadFeedPolicy(), trial = trialCommit(ctx.universeRoot);
    let runs = 0;
    /** One run of the shipped graph by hand: what is live, what is staged, and the person who says yes. */
    const byHand = async (o: { live: string; staged: string; liveMore?: object; more?: object; commit?: string; says?: 'approved' | 'rejected' }) => {
      const root = join(ctx.universeRoot, `run-${runs++}`), stagedDir = join(root, 'staged'), zip = `Elanous-${o.staged}-arm64.zip`;
      const pointer = (version: string, more: object = {}) => JSON.stringify({ v: 1, channels: { stable: { version }, ...more }, published_at: '2026-12-31T00:00:00Z', kid: 'test-key', signature: 'fixture-signature' });
      mkdirSync(join(stagedDir, folder), { recursive: true });
      writeFileSync(join(stagedDir, 'pointer.json'), pointer(o.staged, o.more));
      writeFileSync(join(stagedDir, folder, 'latest-mac.yml'), `version: ${o.staged}\npath: ${zip}\n`);
      for (const name of [zip, `${zip}.blockmap`]) writeFileSync(join(stagedDir, folder, name), name);
      for (const channel of Object.keys(o.more ?? {})) {
        mkdirSync(join(stagedDir, channel, 'mac-arm64'), { recursive: true });
        writeFileSync(join(stagedDir, channel, 'mac-arm64', 'dev-mac.yml'), 'version: 2.0.0-dev.2\npath: Elanous-new.zip\n');
        for (const name of ['Elanous-new.zip', 'Elanous-new.zip.blockmap']) writeFileSync(join(stagedDir, channel, 'mac-arm64', name), name);
      }
      const live = pointer(o.live, o.liveMore), objects = new Map([[`${policy.feed_prefix}pointer.json`, live]]);
      let uploads = 0, upload: Record<string, unknown> = {};
      const options: Parameters<typeof runGraph>[1] = {
        input: { stagedDir, app: 'elanous', ...(o.commit ? { commit: o.commit } : {}) }, quiet: true, routeGraphEvents: false,
        deps: { root, runBash: async (_body, opts) => {
          let stdout = '';
          const exitCode = await runDesktopFeedGraphNode({
            env: opts.env ?? { NODE_ENV: 'test' }, from: trial.from,
            finish: (node, _version, result) => { if (node === 'upload') upload = result; stdout = JSON.stringify(result); return result.outcome === 'ok' ? 0 : 1; },
            run: (_command, args) => { uploads++; objects.set(args.at(-1)!.slice(policy.bucket.length + 1), readFileSync(args.at(-2)!, 'utf8')); return { status: 0, stdout: '', stderr: '' }; },
            fetchFeed: async (url, init) => {
              const content = objects.get(policy.feed_prefix + url.href.slice(policy.public_feed_base.length));
              if (content === undefined) return new Response(null, { status: 404 });
              if (new Headers(init?.headers).get('if-none-match') === etag) return new Response(null, { status: 304 });
              return new Response(content, { headers: { etag, 'x-goog-generation': '1' } });
            },
          });
          return { exitCode, stdout, stderr: '' };
        } },
      };
      const waiting = await runGraph(GRAPH, options);
      assert.deepEqual([waiting.status, uploads], ['awaiting-approval', 0]);
      decideGraphApproval(waiting.graphId, waiting.runId, o.says ?? 'approved', 'test-operator', root);
      const done = await runGraph(GRAPH, { ...options, resumeRunId: waiting.runId });
      return { status: done.status, uploads, same: objects.get(`${policy.feed_prefix}pointer.json`) === live, names: upload.customerNames ?? null, said: String(upload.summary ?? '') };
    };
    const refused = (r: Awaited<ReturnType<typeof byHand>>, why: RegExp) => { assert.deepEqual([r.status, r.uploads, r.same, r.names], ['failed', 0, true, null]); assert.match(r.said, why); };
    const back = { live: '1.0.1', staged: '1.0.0' }, forward = { live: '1.0.0', staged: '1.0.1' };

    trial.list('Acmeco');
    const taken = await byHand(back);
    assert.deepEqual([taken.status, taken.same, taken.names], ['done', false, 'not looked through']);
    assert.match(taken.said, /not looked through for customer names/);
    // Not approved: nothing moves. A new version without its commit stays refused, and the refusal names the field.
    const no = await byHand({ ...back, says: 'rejected' });
    assert.deepEqual([no.status, no.uploads, no.same], ['failed', 0, true]);
    refused(await byHand(forward), /«commit» in the input of the graph desktop-feed-publish/);
    // One channel goes back and another one brings something new: that is no rollback.
    refused(await byHand({ ...back, liveMore: { dev: { version: '2.0.0-dev.1' } }, more: { dev: { version: '2.0.0-dev.2' } } }), /not known which commit/);
    // With the commit it is looked through, on the way back too.
    const seen = await byHand({ ...back, commit: trial.commit });
    assert.deepEqual([seen.status, seen.names], ['done', null]);
    assert.equal((await byHand({ ...forward, commit: trial.commit })).status, 'done');
    trial.list(TRIAL_NAME);
    refused(await byHand({ ...back, commit: trial.commit }), /customer #1 in 1 files/);
    // The list is lost at the same bad moment: taking back still works.
    for (const end of ['', '.last-good']) rmSync(`${trial.from.listPath}${end}`, { force: true });
    assert.deepEqual([(await byHand(back)).names, runs], ['not looked through', 8]);
    ctx.recorder.event('feed.rollback', { runs });
    return { ok: true };
  },
}];
