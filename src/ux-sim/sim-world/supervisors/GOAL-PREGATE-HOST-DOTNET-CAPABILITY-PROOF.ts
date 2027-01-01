import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskPrHeads, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-HOST-DOTNET-CAPABILITY-PROOF',
  title: 'C# pregate waits for same-head files, then routes to a dotnet host',
  async run(ctx) {
    const root = ctx.universeRoot;
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = loadJobKinds();
    const now = Date.now();
    const head = 'a'.repeat(40);
    const target = { slug: null };
    const file = snapshotPath(root, target);
    mkdirSync(dirname(file), { recursive: true });
    const ask = (pr: string, changed_files?: string) => submit(store, kinds, {
      kind: 'pregate-light', by: 'SIM', params: { pr, head, ...(changed_files ? { changed_files } : {}) },
    }, now).job;
    const cs = ask('1'); // First dispatch has no snapshot at all.
    const explicit = ask('3', 'src/Program.cs');
    const omitted = ask('4');
    const [plain, sdk] = DEFAULT_HOSTS.filter(h => h.roles.includes('gate')).map(h => h.host);
    const pass = (ready: boolean) => dispatchOnce(store, kinds, {
      nowMs: now, runnerHost: plain!, alive: () => true, kill: () => {}, launch: () => process.pid,
      registryHosts: () => new Set([plain!, sdk!]), prHeads: () => liveDeskPrHeads(root, now, target),
      room: () => [{ host: plain!, free: 20 }, { host: sdk!, free: 20, tags: ready ? ['capability:dotnet'] : [] }],
    });
    const noSnapshot = dispatchOnce(store, kinds, {
      nowMs: now, runnerHost: plain!, alive: () => true, kill: () => {}, launch: () => process.pid,
      registryHosts: () => new Set([plain!, sdk!]), prHeads: () => null,
      room: () => [{ host: plain!, free: 20 }, { host: sdk!, free: 20 }],
    });
    if (noSnapshot.launched.some(j => j.key === cs.key) || store.read(cs.key)?.status !== 'queued') return { ok: false, diff: 'unreadable snapshot dispatched unknown requirements' };
    const first = pass(false);
    const firstCs = store.read(cs.key);

    const writeSnapshot = (pr4Files?: { path: string }[]) => writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: now, prs: [
      { number: 1, headRefOid: head, files: [{ path: 'Verify.cs' }] },
      { number: 2, headRefOid: head, files: [{ path: 'src/index.ts' }] },
      { number: 3, headRefOid: head, files: [{ path: 'src/Program.cs' }] },
      { number: 4, headRefOid: head, ...(pr4Files ? { files: pr4Files } : {}) },
    ] }));
    writeSnapshot(); // PR 4 has a matching head but its changed-file list is absent.
    const second = pass(true);
    const beforeFiles = store.read(omitted.key);
    writeSnapshot([{ path: 'Verify.cs' }]); // The same-head file list recovers on a later pass.
    const third = pass(true);
    const actual = {
      firstCsHost: first.launched.find(j => j.key === cs.key)?.host,
      firstCsStatus: firstCs?.status,
      firstLaunchCount: first.launched.length,
      fileListWait: second.waiting?.find(w => w.key === omitted.key)?.why,
      omittedStillQueued: beforeFiles?.status,
      csHost: second.launched.find(j => j.key === cs.key)?.host,
      explicitHost: second.launched.find(j => j.key === explicit.key)?.host,
      recoveredHost: third.launched.find(j => j.key === omitted.key)?.host,
    };
    ctx.recorder.event('pregate.dotnet', actual);
    return actual.firstCsHost === undefined && actual.firstCsStatus === 'queued' && actual.firstLaunchCount === 0
      && actual.fileListWait?.includes('same-head PR file list') && actual.omittedStillQueued === 'queued'
      && actual.csHost === sdk && actual.explicitHost === sdk && actual.recoveredHost === sdk
      ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
