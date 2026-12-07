// SIM-WORLD smart-merge · LATEST-LOCAL-GIT-SOURCE (0.4.2 P0).
// Real temp bare origin + author clone + land clone + real refs/pull/<N>/head + instrumented fake gh counter:
//   1) SM-LATEST-LOCAL-GIT-SOURCE: main landing · open PR head update · changed files · file overlap · land tick with 0 gh pr view calls.
//   2) SM-LATEST-LOCAL-GIT-FAIL-STALE: fetch failure & stale local-git/snapshot fail closed (never false latest) · durable reason & recovery.
//   4) SM-LATEST-LOCAL-GIT-REFRESH-DEADLOCK: a one-PR refresh after a land keeps the other heads · a stale state is refreshed at
//      tick start on its cadence (never a permanent «pr re-read failed») · the next PRs land in consecutive ticks.
//   5) SM-LATEST-LOCAL-GIT-ONE-REFRESHER (GIT-OCCAM 12-06): a live refresher holds the lock → readers spawn 0 git and read the last
//      state · a dead holder is broken · a failing PR batch = batch · main · one retry (never a per-PR fetch of the open set), heads
//      kept, retried once per cadence · a PR not held is fetched once by the reader that needs it.
//   3) SM-GH-GLOBAL-GRAPHQL-CAP: global GraphQL sum cap across seats + reserved lanes blocks reads once reached · writes & REST still pass.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { buildOverlapMap, loadOverlapPolicy, type FeatureNode } from '../../../kit/feature-overlap/index.js';
import { localPrDiffFiles, localPrRefHead, spawnGit } from '../../../kit/feature-overlap/git.js';
import {
  ghGovernorPolicyPath, governGhRun, graphRunActor, parseGhGovernorPolicy,
  type GhGovernorPolicy, type RawGhRun,
} from '../../../kit/gh-governor/index.js';
import {
  assessLocalGitLatest, defaultLocalGitRunner, detectLocalPrLanded, localGitLatestPath, detectLocalPrOverlap, readLocalGitLatestState, readLocalPrChangedFiles,
  readLocalPrHead, readOpenPrSnapshot, readPrFromLocalLatest, refreshLocalGitLatest, refreshLocalGitLatestAtTickStart,
  type LocalGitRunner, type OpenPrRecord, type SnapshotRun,
} from '../../../kit/gh-governor/open-pr-snapshot.js';
import { loadLivenessPolicy } from '../../../kit/pin-liveness/index.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { GH_GOV_DEVICE, type GhGovDevice } from './gh-governor-scenes.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-11-30T14:00:00.000Z');
const TARGET = { slug: 'acme/latest-git' };
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const policyText = () => readFileSync(ghGovernorPolicyPath(REPO), 'utf8');

function gitMust(cwd: string, args: readonly string[]): string {
  // Source: bounded local-only git test helper (no network).
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.test',
      GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.test',
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} rc=${r.status}: ${r.stderr}`);
  return r.stdout.trim();
}

function writeRel(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

interface LocalGitUniverse {
  readonly stateRoot: string;
  readonly origin: string;
  readonly author: string;
  readonly land: string;
  pushPr(pr: number, branch: string, files: Record<string, string>, msg: string, fromRef?: string): string;
  squashLandToMain(pr: number, branch: string, msg: string): string;
}

function makeGitUniverse(root: string, baseFiles: Record<string, string>): LocalGitUniverse {
  const stateRoot = join(root, 'state');
  const origin = join(root, 'origin.git');
  const author = join(root, 'author');
  const land = join(root, 'land');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(origin, { recursive: true });
  gitMust(origin, ['init', '--bare', '-b', 'main']);
  gitMust(root, ['clone', '-q', origin, author]);
  gitMust(author, ['checkout', '-q', '-b', 'main']);
  writeRel(author, baseFiles);
  gitMust(author, ['add', '.']);
  gitMust(author, ['commit', '-q', '-m', 'init']);
  gitMust(author, ['push', '-q', '-u', 'origin', 'main']);
  gitMust(root, ['clone', '-q', origin, land]);

  const pushPr = (pr: number, branch: string, files: Record<string, string>, msg: string, fromRef?: string): string => {
    if (fromRef) {
      gitMust(author, ['checkout', '-q', '-B', branch, fromRef]);
    } else {
      gitMust(author, ['checkout', '-q', branch]);
    }
    writeRel(author, files);
    gitMust(author, ['add', '.']);
    gitMust(author, ['commit', '-q', '-m', msg]);
    gitMust(author, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    gitMust(author, ['push', '-q', 'origin', `HEAD:refs/pull/${pr}/head`]);
    return gitMust(author, ['rev-parse', 'HEAD']);
  };

  const squashLandToMain = (pr: number, branch: string, msg: string): string => {
    gitMust(author, ['checkout', '-q', 'main']);
    gitMust(author, ['merge', '--squash', '-q', branch]);
    gitMust(author, ['commit', '-q', '-m', `${msg} (#${pr})`]);
    gitMust(author, ['push', '-q', 'origin', 'main']);
    return gitMust(author, ['rev-parse', 'HEAD']);
  };

  return { stateRoot, origin, author, land, pushPr, squashLandToMain };
}

async function withGov(ctx: SimWorldScenarioContext, body: (d: GhGovDevice) => Promise<SimWorldScenarioOutcome>): Promise<SimWorldScenarioOutcome> {
  const d = ctx.device<GhGovDevice>(GH_GOV_DEVICE);
  try { return await body(d); } finally { d.disposeAll(); }
}

export const localGitLatestScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SM-LATEST-LOCAL-GIT-SOURCE',
    title: 'latest-refresh syncs origin/main + refs/pull/N/head (API 0) → head/files/overlap/landing match locally with 0 gh pr view calls',
    devices: [GH_GOV_DEVICE],
    run: (ctx) => withGov(ctx, async (d) => {
      const root = d.tmp();
      const policy = parseGhGovernorPolicy(policyText());
      const tag = `s${ctx.seed}`;
      const sharedFile = `src/shared-${tag}.ts`;
      const fileA = `src/feat-a-${tag}.ts`;
      const fileA2 = `src/feat-a2-${tag}.ts`;
      const fileB = `src/feat-b-${tag}.ts`;
      const prA = 51000 + ctx.seed * 10 + 1;
      const prB = 51000 + ctx.seed * 10 + 2;

      const baseShared = ['export const top = 0;', '', '// mid-1', '// mid-2', '// mid-3', '// mid-4', '', 'export const bottom = 0;', ''].join('\n');
      const aShared = ['export const top = 1;', '', '// mid-1', '// mid-2', '// mid-3', '// mid-4', '', 'export const bottom = 0;', ''].join('\n');
      const bShared = ['export const top = 0;', '', '// mid-1', '// mid-2', '// mid-3', '// mid-4', '', 'export const bottom = 2;', ''].join('\n');
      const u = makeGitUniverse(root, { [sharedFile]: baseShared });
      const headA1 = u.pushPr(prA, `feat/a-${tag}`, { [sharedFile]: aShared, [fileA]: 'export const fa = 1;\n' }, 'feat A1', 'main');
      const headB1 = u.pushPr(prB, `feat/b-${tag}`, { [sharedFile]: bShared, [fileB]: 'export const fb = 2;\n' }, 'feat B1', 'main');

      let now = T0;
      const ghCalls: string[] = [];
      let ghPrViewCalls = 0;
      const openRows: Array<{ number: number; headRefOid: string; headRefName: string; files: Array<{ path: string }> }> = [
        { number: prA, headRefOid: headA1, headRefName: `feat/a-${tag}`, files: [{ path: fileA }, { path: sharedFile }] },
        { number: prB, headRefOid: headB1, headRefName: `feat/b-${tag}`, files: [{ path: fileB }, { path: sharedFile }] },
      ];
      const fakeGh = (args: string[]): SnapshotRun => {
        const label = `${args[0] ?? ''} ${args[1] ?? ''}`.trim();
        ghCalls.push(label);
        if (args[0] === 'pr' && args[1] === 'view') {
          ghPrViewCalls++;
          return { ok: false, exitCode: 99, stdout: '', stderr: 'FORBIDDEN: gh pr view called on land/pregate path' };
        }
        if (args[0] === 'pr' && args[1] === 'list') {
          const payload = openRows.map(r => ({
            number: r.number, headRefOid: r.headRefOid, headRefName: r.headRefName, baseRefName: 'main',
            isDraft: false, state: 'OPEN', title: `PR ${r.number}`, author: { login: 'tc' }, body: `칸: CELL-${r.number}`, labels: [], files: r.files,
          }));
          return { ok: true, exitCode: 0, stdout: JSON.stringify(payload), stderr: '' };
        }
        return { ok: false, exitCode: 2, stdout: '', stderr: `unexpected gh call: ${label}` };
      };

      // 1) One shared snapshot read + one latest-refresh (API 0).
      const snap1 = readOpenPrSnapshot(TARGET, { stateRoot: u.stateRoot, now: () => now, policy, run: fakeGh, sleep: () => {} });
      const ref1 = refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, prNumbers: snap1.prs.map(p => p.number) });
      if (!ref1.ok) return fail('refresh-1', ref1.reason);

      // Verify local head, changed files, and overlap match exact git truth.
      const qDeps = { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy };
      const localA1 = readLocalPrHead(TARGET, prA, qDeps);
      const filesA1 = readLocalPrChangedFiles(TARGET, prA, qDeps);
      const overlap1 = detectLocalPrOverlap(TARGET, prA, prB, qDeps);
      if (!localA1.ok || localA1.head !== headA1) return fail('head-a1', JSON.stringify(localA1));
      if (!filesA1.ok || JSON.stringify(filesA1.files) !== JSON.stringify([fileA, sharedFile].sort())) return fail('files-a1', JSON.stringify(filesA1));
      if (!overlap1.ok || JSON.stringify(overlap1.sharedFiles) !== JSON.stringify([sharedFile])) return fail('overlap-1', JSON.stringify(overlap1));

      // Verify train-manager feature-overlap consumer reads synced refs & diffs with 0 fetches.
      const overlapPolicy = loadOverlapPolicy();
      const livenessPolicy = loadLivenessPolicy();
      const gitTimeout = overlapPolicy.gitTimeoutMs;
      const fmHeadA = localPrRefHead(spawnGit, u.land, prA, gitTimeout, policy.localGitLatest.prRefPrefix);
      const fmHeadB = localPrRefHead(spawnGit, u.land, prB, gitTimeout, policy.localGitLatest.prRefPrefix);
      const fmFilesA = fmHeadA ? localPrDiffFiles(spawnGit, u.land, 'refs/remotes/origin/main', fmHeadA, gitTimeout) : null;
      const fmFilesB = fmHeadB ? localPrDiffFiles(spawnGit, u.land, 'refs/remotes/origin/main', fmHeadB, gitTimeout) : null;
      if (fmHeadA !== headA1 || fmHeadB !== headB1 || !fmFilesA || !fmFilesB) return fail('feature-overlap-git', JSON.stringify({ fmHeadA, fmHeadB, fmFilesA, fmFilesB }));
      const nodes: FeatureNode[] = [
        { id: `pr:${prA}`, stage: 'ready', pr: prA, head: fmHeadA, files: fmFilesA, evidence: [{ source: 'push', atMs: now }] },
        { id: `pr:${prB}`, stage: 'ready', pr: prB, head: fmHeadB, files: fmFilesB, evidence: [{ source: 'push', atMs: now }] },
      ];
      const omap = buildOverlapMap(nodes, overlapPolicy, livenessPolicy, now);
      if (omap.edges.length !== 1 || JSON.stringify(omap.edges[0]!.files) !== JSON.stringify([sharedFile])) {
        return fail('feature-overlap-edge', JSON.stringify(omap.edges));
      }

      // 2) Open PR head change: push a second commit to prA, run latest-refresh after 2m cadence (0 gh calls!).
      const headA2 = u.pushPr(prA, `feat/a-${tag}`, { [fileA2]: 'export const fa2 = 2;\n' }, 'feat A2');
      now += (policy.localGitLatest.refreshIntervalSec + 1) * 1000;
      const ref2 = refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, prNumbers: [prA, prB] });
      if (!ref2.ok) return fail('refresh-2', ref2.reason);
      const resolvedA2 = resolveLandPrNow(prA, {
        repo: { root: u.land, slug: TARGET.slug }, stateRoot: u.stateRoot, now: () => now, policy,
        snapshot: { fetchedAt: now, prs: snap1.prs, source: 'cache' },
      });
      if (!resolvedA2 || resolvedA2.head !== headA2 || resolvedA2.state !== 'OPEN' || JSON.stringify(resolvedA2.files) !== JSON.stringify([fileA, fileA2, sharedFile].sort())) {
        return fail('head-update-local', JSON.stringify(resolvedA2));
      }

      // 3) Main landing injection: squash-land prA into origin/main, run latest-refresh, run land tick — assert 0 gh pr view calls.
      u.squashLandToMain(prA, `feat/a-${tag}`, 'feat: land A');
      now += 10_000;
      const ref3 = refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, prNumbers: [prA, prB], force: true });
      if (!ref3.ok) return fail('refresh-3', ref3.reason);
      const landedA = detectLocalPrLanded(TARGET, prA, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy });
      const landedB = detectLocalPrLanded(TARGET, prB, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy });
      if (!landedA.ok || !landedA.landed || landedA.basis !== 'squash-grep') return fail('landed-a', JSON.stringify(landedA));
      if (!landedB.ok || landedB.landed) return fail('landed-b', JSON.stringify(landedB));

      const afterA = resolveLandPrNow(prA, {
        repo: { root: u.land, slug: TARGET.slug }, stateRoot: u.stateRoot, now: () => now, policy,
        snapshot: { fetchedAt: now, prs: snap1.prs, source: 'cache' },
      });
      if (!afterA || afterA.state !== 'MERGED') return fail('prnow-merged', JSON.stringify(afterA));

      // Land graph live tick using shared snapshot + resolveLandPrNow + prefetchHeads(refreshLocalGitLatest) — 0 gh pr view calls.
      openRows.splice(0, 1); // prA merged
      const snap2 = readOpenPrSnapshot(TARGET, { stateRoot: u.stateRoot, now: () => now, policy, run: fakeGh, sleep: () => {} });
      const landDeps: LandDeps = {
        now: () => new Date(now), stateRoot: u.stateRoot, mode: 'live', slots: 1,
        listPrs: async () => snap2.prs.map((p): PrInfo => ({ number: p.number, head: p.headRefOid, base: 'main', draft: false, state: 'OPEN', title: p.title ?? '', author: 'TC', files: p.files.map(f => f.path), body: p.number === prB ? `after: #${prA}` : (p.body ?? '') })),
        prNow: async (n) => resolveLandPrNow(n, { repo: { root: u.land, slug: TARGET.slug }, stateRoot: u.stateRoot, now: () => now, policy, snapshot: { fetchedAt: snap2.fetchedAt, prs: snap2.prs, source: snap2.source } }),
        prefetchHeads: (prs) => { refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, prNumbers: prs.map(p => p.number) }); },
        receipt: (n, h) => (n === prB && h === headB1 ? { dir: '/r', head: h, host: 'sim', focused: ['t.test.ts'], rawDir: '', focusedExit: 0 } : null),
        olderReceiptHead: () => null,
        focused: () => ({ pass: 5, fail: 0 }),
        security: () => [],
        land: async (p) => {
          u.squashLandToMain(p.number, `feat/b-${tag}`, 'feat: land B');
          refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, prNumbers: [p.number], force: true });
          return { rc: 0, text: 'MERGED' };
        },
        post: () => {}, record: () => {},
      };
      const tick = await tickLand(landDeps);
      ctx.recorder.event('smart-merge:latest-local-git-source', {
        seed: ctx.seed,
        ghPrViewCalls,
        ghListCalls: ghCalls.filter(c => c === 'pr list').length,
        headUpdated: resolvedA2.head === headA2,
        a2FilesCount: resolvedA2.files.length,
        overlapCount: overlap1.sharedFiles.length,
        landedABasis: landedA.basis,
        tickLanded: tick.landed,
      });
      if (tick.error || JSON.stringify(tick.landed) !== JSON.stringify([prB])) return fail('tick-land', JSON.stringify(tick));
      if (ghPrViewCalls !== 0) return fail('gh-pr-view-nonzero', JSON.stringify({ ghPrViewCalls, ghCalls }));
      return { ok: true };
    }),
  },
  {
    id: 'SM-LATEST-LOCAL-GIT-FAIL-STALE',
    title: 'fetch failure and stale local-git/snapshot refuse false latest verdicts, record reason, and recover cleanly',
    devices: [GH_GOV_DEVICE],
    run: (ctx) => withGov(ctx, async (d) => {
      const root = d.tmp();
      const policy = parseGhGovernorPolicy(policyText());
      const pr = 52000 + ctx.seed;
      const u = makeGitUniverse(root, { 'src/core.ts': 'export const v = 1;\n' });
      const head1 = u.pushPr(pr, `feat/f-${ctx.seed}`, { 'src/core.ts': 'export const v = 2;\n' }, 'feat v2', 'main');
      const snapPrs: OpenPrRecord[] = [{
        number: pr, headRefOid: head1, headRefName: `feat/f-${ctx.seed}`, baseRefName: 'main',
        isDraft: false, state: 'OPEN', title: 'v2', author: { login: 'tc' }, files: [{ path: 'src/core.ts' }],
      }];

      let now = T0;
      const okRef = refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, prNumbers: [pr] });
      if (!okRef.ok) return fail('initial-refresh', okRef.reason);

      // 1) Inject fetch failure: must fail closed (never report fresh latest) and record failure reason.
      now += (policy.localGitLatest.refreshIntervalSec + 5) * 1000;
      const brokenGit: LocalGitRunner = () => ({ status: 128, stdout: '', stderr: 'fatal: unable to access origin: simulated network down' });
      const failRef = refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, prNumbers: [pr], git: brokenGit });
      if (failRef.ok) return fail('expected-fetch-fail', JSON.stringify(failRef));
      const assessFailed = assessLocalGitLatest(u.stateRoot, TARGET, policy, now);
      const headWhileFailed = readLocalPrHead(TARGET, pr, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy });
      const prNowWhileFailed = resolveLandPrNow(pr, {
        repo: { root: u.land, slug: TARGET.slug }, stateRoot: u.stateRoot, now: () => now, policy,
        snapshot: { fetchedAt: now, prs: snapPrs, source: 'cache' },
      });
      const stAfterFail = readLocalGitLatestState(u.stateRoot, TARGET);
      if (assessFailed.ok || assessFailed.status !== 'failed' || !assessFailed.reason.includes('simulated network down')) return fail('assess-failed', JSON.stringify(assessFailed));
      if (headWhileFailed.ok || headWhileFailed.status !== 'failed') return fail('head-while-failed', JSON.stringify(headWhileFailed));
      if (prNowWhileFailed !== null) return fail('prnow-not-fail-closed', JSON.stringify(prNowWhileFailed));
      if (!stAfterFail?.lastFailure || stAfterFail.failures !== 1 || !stAfterFail.lastFailure.reason.includes('simulated network down')) {
        return fail('failure-not-recorded', JSON.stringify(stAfterFail));
      }

      // 2) Recovery: fetch succeeds again → lastRecovery recorded, lastError cleared, queries work.
      const failAt = now;
      now += 30_000;
      const recRef = refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, prNumbers: [pr] });
      if (!recRef.ok || !recRef.recovered) return fail('recovery-failed', JSON.stringify(recRef));
      const stRecovered = readLocalGitLatestState(u.stateRoot, TARGET);
      if (!stRecovered?.lastRecovery || stRecovered.lastError !== null || stRecovered.lastRecovery.fromFailureAt !== failAt || !stRecovered.lastRecovery.previousReason.includes('simulated network down')) {
        return fail('recovery-not-recorded', JSON.stringify(stRecovered));
      }
      const prNowRecovered = resolveLandPrNow(pr, {
        repo: { root: u.land, slug: TARGET.slug }, stateRoot: u.stateRoot, now: () => now, policy,
        snapshot: { fetchedAt: now, prs: snapPrs, source: 'cache' },
      });
      if (!prNowRecovered || prNowRecovered.head !== head1 || prNowRecovered.state !== 'OPEN') return fail('prnow-recovered', JSON.stringify(prNowRecovered));

      // 3) Stale local-git-latest (past stale_max_sec) → fail closed.
      const staleGitTime = now + (policy.localGitLatest.staleMaxSec + 5) * 1000;
      const assessStale = assessLocalGitLatest(u.stateRoot, TARGET, policy, staleGitTime);
      const prNowStaleGit = resolveLandPrNow(pr, {
        repo: { root: u.land, slug: TARGET.slug }, stateRoot: u.stateRoot, now: () => staleGitTime, policy,
        snapshot: { fetchedAt: staleGitTime, prs: snapPrs, source: 'cache' },
      });
      if (assessStale.ok || assessStale.status !== 'stale' || prNowStaleGit !== null) {
        return fail('stale-git-not-refused', JSON.stringify({ assessStale, prNowStaleGit }));
      }

      // 4) Fresh local-git-latest + stale open-PR snapshot (past snapshot.stale_max_sec) → fail closed.
      const freshAgainTime = staleGitTime + 5_000;
      const refFresh = refreshLocalGitLatest(TARGET, { stateRoot: u.stateRoot, repo: u.land, now: () => freshAgainTime, policy, prNumbers: [pr], force: true });
      if (!refFresh.ok) return fail('ref-fresh', refFresh.reason);
      const oldSnapTime = freshAgainTime - (policy.snapshot.staleMaxSec + 30) * 1000;
      const readStaleSnap = readPrFromLocalLatest(TARGET, pr, {
        stateRoot: u.stateRoot, repo: u.land, now: () => freshAgainTime, policy,
        snapshot: { fetchedAt: oldSnapTime, prs: snapPrs },
      });
      if (readStaleSnap.ok || readStaleSnap.status !== 'stale') return fail('stale-snap-not-refused', JSON.stringify(readStaleSnap));

      ctx.recorder.event('smart-merge:latest-local-git-fail-stale', {
        seed: ctx.seed,
        failStatus: assessFailed.status,
        failures: stAfterFail.failures,
        recovered: recRef.recovered,
        staleGitStatus: assessStale.status,
        staleSnapStatus: readStaleSnap.status,
      });
      return { ok: true };
    }),
  },
  {
    id: 'SM-LATEST-LOCAL-GIT-REFRESH-DEADLOCK',
    title: 'one-PR refresh after a land keeps the other heads · stale local-git latest is refreshed at tick start on its cadence · following PRs land tick after tick',
    devices: [GH_GOV_DEVICE],
    run: (ctx) => withGov(ctx, async (d) => {
      const root = d.tmp();
      const policy = parseGhGovernorPolicy(policyText());
      const tag = `s${ctx.seed}`;
      const prs = [1, 2, 3].map(i => 53000 + ctx.seed * 10 + i);
      const [prA, prB, prC] = prs as [number, number, number];
      const u = makeGitUniverse(root, { 'src/core.ts': 'export const v = 0;\n' });
      const heads = new Map<number, string>();
      for (const n of prs) heads.set(n, u.pushPr(n, `feat/${n}-${tag}`, { [`src/f-${n}.ts`]: `export const f = ${n};\n` }, `feat ${n}`, 'main'));
      const open = new Set(prs);
      const rows = (): OpenPrRecord[] => prs.filter(n => open.has(n)).map(n => ({
        number: n, headRefOid: heads.get(n)!, headRefName: `feat/${n}-${tag}`, baseRefName: 'main', isDraft: false, state: 'OPEN',
        title: `PR ${n}`, author: { login: 'tc' }, files: [{ path: `src/f-${n}.ts` }],
      }));
      let now = T0;
      const q = { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy };
      const prNow = (n: number) => resolveLandPrNow(n, { repo: { root: u.land, slug: TARGET.slug }, stateRoot: u.stateRoot, now: () => now, policy,
        snapshot: { fetchedAt: now, prs: rows(), source: 'cache' } });

      // 0) tick-start refresh of the whole open set → three heads
      const r0 = refreshLocalGitLatestAtTickStart(TARGET, { ...q, prNumbers: prs });
      if (!r0.ok || Object.keys(r0.state.prHeads).length !== 3) return fail('refresh-0', JSON.stringify(r0));

      // ① land A by hand, then the land path's one-PR forced refresh → B and C heads are still there and still re-read
      u.squashLandToMain(prA, `feat/${prA}-${tag}`, 'land A'); open.delete(prA);
      now += 5_000;
      const r1 = refreshLocalGitLatest(TARGET, { ...q, prNumbers: [prA], force: true });
      if (!r1.ok) return fail('refresh-1', r1.reason);
      const kept = [prB, prC].map(n => r1.state.prHeads[String(n)] === heads.get(n));
      const reread1 = [prB, prC].map(n => prNow(n)?.head === heads.get(n));
      if (kept.includes(false) || reread1.includes(false)) return fail('partial-refresh-wipe', JSON.stringify({ kept, reread1, prHeads: r1.state.prHeads }));

      // ② nothing refreshes for longer than stale_max_sec → re-read fails closed (never a false latest) …
      now += (policy.localGitLatest.staleMaxSec + 60) * 1000;
      if (prNow(prB) !== null) return fail('stale-not-closed', 'prNow answered from a stale local-git latest');

      // … and the land tick recovers on its own: listPrs refreshes at tick start (cadence) → B lands, then C lands the next tick
      const refreshes: Array<'fetched' | 'fresh' | 'failed'> = [];
      const reReadFailed: number[] = [];
      const tick = (tickNo: number) => tickLand({
        now: () => new Date(now), stateRoot: u.stateRoot, mode: 'live', slots: 1,
        listPrs: async () => {
          const r = refreshLocalGitLatestAtTickStart(TARGET, { ...q, prNumbers: rows().map(p => p.number) });
          refreshes.push(!r.ok ? 'failed' : r.skipped ? 'fresh' : 'fetched');
          return rows().map((p): PrInfo => ({ number: p.number, head: p.headRefOid, base: 'main', draft: false, state: 'OPEN', title: p.title ?? '', author: 'TC', files: p.files.map(f => f.path), body: '' }));
        },
        prNow: async (n) => prNow(n),
        receipt: (n, h) => (heads.get(n) === h ? { dir: `/r/${n}`, head: h, host: 'sim', focused: ['t.test.ts'], rawDir: '', focusedExit: 0 } : null),
        olderReceiptHead: () => null,
        focused: () => ({ pass: 5, fail: 0 }),
        security: () => [],
        land: async (p) => {
          u.squashLandToMain(p.number, `feat/${p.number}-${tag}`, `land ${p.number} (tick ${tickNo})`); open.delete(p.number);
          refreshLocalGitLatest(TARGET, { ...q, prNumbers: [p.number], force: true });
          return { rc: 0, text: 'MERGED' };
        },
        post: () => {}, record: () => {},
      });
      const landed: number[] = [];
      for (const tickNo of [1, 2]) {
        const t = await tick(tickNo);
        if (t.error) return fail(`tick-${tickNo}-error`, t.error);
        landed.push(...t.landed);
        reReadFailed.push(...t.decisions.filter(x => x.why === 'pr re-read failed').map(x => x.pr));
        now += 10_000; // the next tick is inside refresh_interval_sec: its start refresh is a cadence no-op
      }
      ctx.recorder.event('smart-merge:latest-local-git-refresh-deadlock', { seed: ctx.seed, kept, reread1, refreshes, landed, reReadFailed });
      if (JSON.stringify(landed) !== JSON.stringify([prB, prC])) return fail('landed', JSON.stringify({ landed, refreshes, reReadFailed }));
      if (reReadFailed.length !== 0) return fail('re-read-failed', JSON.stringify(reReadFailed));
      if (JSON.stringify(refreshes) !== JSON.stringify(['fetched', 'fresh'])) return fail('cadence', JSON.stringify(refreshes));
      return { ok: true };
    }),
  },
  {
    id: 'SM-LATEST-LOCAL-GIT-ONE-REFRESHER',
    title: 'one local-git refresher at a time · busy = 0 git spawned · failing PR batch = 3 fetches (never per-PR) · backoff per cadence · a PR not held is fetched once by its reader',
    devices: [GH_GOV_DEVICE],
    run: (ctx) => withGov(ctx, async (d) => {
      const root = d.tmp();
      const policy = parseGhGovernorPolicy(policyText());
      const tag = `s${ctx.seed}`;
      const prs = [1, 2, 3].map(i => 54000 + ctx.seed * 10 + i);
      const [prA, prB, prC] = prs as [number, number, number];
      const prD = 54000 + ctx.seed * 10 + 4;
      const u = makeGitUniverse(root, { 'src/core.ts': 'export const v = 0;\n' });
      const heads = new Map<number, string>();
      for (const n of prs) heads.set(n, u.pushPr(n, `feat/${n}-${tag}`, { [`src/f-${n}.ts`]: `export const f = ${n};\n` }, `feat ${n}`, 'main'));
      const calls: string[][] = [];
      let prBatchBroken = false;
      const git: LocalGitRunner = (cwd, args, t) => {
        calls.push([...args]);
        const prSpecs = args.filter(a => a.includes('refs/pull/')).length;
        if (prBatchBroken && args[0] === 'fetch' && prSpecs > 1) return { status: 1, stdout: '', stderr: "error: cannot lock ref 'refs/remotes/origin/pr/1': simulated race" };
        return defaultLocalGitRunner(cwd, args, t);
      };
      const fetches = () => calls.filter(a => a[0] === 'fetch');
      let now = T0;
      const q = { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, git, pid: 4242 };
      const lock = `${localGitLatestPath(u.stateRoot, TARGET)}.refresh.lock`;
      const step = () => { now += (policy.localGitLatest.refreshIntervalSec + 5) * 1000; calls.length = 0; };

      const r0 = refreshLocalGitLatestAtTickStart(TARGET, { ...q, prNumbers: prs });
      if (!r0.ok || r0.skipped || Object.keys(r0.state.prHeads).length !== 3) return fail('refresh-0', JSON.stringify(r0));

      // ① a live refresher holds the lock → the reader reads the last state, 0 git spawned
      step();
      writeFileSync(lock, `9999 ${now}`);
      const busy = refreshLocalGitLatestAtTickStart(TARGET, { ...q, prNumbers: prs, alive: () => true });
      const busyGit = calls.length;
      if (!busy.ok || busy.skipped !== 'busy' || busyGit !== 0) return fail('busy', JSON.stringify({ busy, busyGit }));
      const headWhileBusy = readLocalPrHead(TARGET, prB, q);
      if (!headWhileBusy.ok || headWhileBusy.head !== heads.get(prB)) return fail('busy-read', JSON.stringify(headWhileBusy));

      // ② the holder is dead → its lock is broken and this caller refreshes (one batch fetch), then releases
      calls.length = 0;
      const dead = refreshLocalGitLatestAtTickStart(TARGET, { ...q, prNumbers: prs, alive: () => false });
      const deadFetches = fetches().length;
      if (!dead.ok || dead.skipped || deadFetches !== 1) return fail('dead-holder', JSON.stringify({ dead, deadFetches }));
      if (existsSync(lock)) return fail('lock-not-released', lock);

      // ③ the PR batch fails (ref-lock race) → batch · main · one retry, no per-PR fetch · heads kept · lastOkAt not advanced
      step();
      const okAtBefore = readLocalGitLatestState(u.stateRoot, TARGET)!.lastOkAt;
      heads.set(prC, u.pushPr(prC, `feat/${prC}-${tag}`, { [`src/f-${prC}.ts`]: 'export const f = 0;\n' }, `feat ${prC} v2`));
      prBatchBroken = true;
      const broken = refreshLocalGitLatestAtTickStart(TARGET, { ...q, prNumbers: prs });
      const brokenFetches = fetches().map(a => a.filter(x => x.includes('refs/')).length);
      const stBroken = readLocalGitLatestState(u.stateRoot, TARGET)!;
      if (!broken.ok || brokenFetches.length !== 3 || brokenFetches[1] !== 1) return fail('batch-fail-fanout', JSON.stringify({ broken, brokenFetches }));
      if (stBroken.lastOkAt !== okAtBefore || stBroken.lastError !== null || !stBroken.lastFailure?.reason.includes('simulated race')) {
        return fail('batch-fail-state', JSON.stringify(stBroken));
      }
      const keptB = readLocalPrHead(TARGET, prB, q);
      if (!keptB.ok || keptB.head !== heads.get(prB)) return fail('kept-head', JSON.stringify(keptB));

      // ④ inside the cadence another reader does not retry the failing batch (0 git)
      now += 5_000; calls.length = 0;
      const back = refreshLocalGitLatestAtTickStart(TARGET, { ...q, prNumbers: prs });
      if (!back.ok || back.skipped !== 'backoff' || calls.length !== 0) return fail('backoff', JSON.stringify({ back, calls }));

      // ⑤ a PR the state does not hold (opened during the failure) → its reader fetches that one PR once
      const headD = u.pushPr(prD, `feat/${prD}-${tag}`, { [`src/f-${prD}.ts`]: 'export const f = 4;\n' }, `feat ${prD}`, 'main');
      calls.length = 0;
      const snapD: OpenPrRecord[] = [{ number: prD, headRefOid: headD, headRefName: `feat/${prD}-${tag}`, baseRefName: 'main', isDraft: false, state: 'OPEN', title: 'D', author: { login: 'tc' }, files: [] }];
      const readD = readPrFromLocalLatest(TARGET, prD, { ...q, snapshot: { fetchedAt: now, prs: snapD } });
      const dFetches = fetches();
      if (!readD.ok || readD.pr?.headRefOid !== headD || dFetches.length !== 1 || !dFetches[0]!.some(x => x.includes(`refs/pull/${prD}/head`))) {
        return fail('reader-one-fetch', JSON.stringify({ readD, dFetches }));
      }

      // ⑥ next cadence, remote healthy → one batch, lastOkAt advances, the moved head is read
      step(); prBatchBroken = false;
      const healed = refreshLocalGitLatestAtTickStart(TARGET, { ...q, prNumbers: [...prs, prD] });
      const healedFetches = fetches().length;
      const headC = readLocalPrHead(TARGET, prC, q);
      if (!healed.ok || healed.skipped || healedFetches !== 1 || healed.state.lastOkAt !== now || !headC.ok || headC.head !== heads.get(prC)) {
        return fail('healed', JSON.stringify({ healed, healedFetches, headC }));
      }
      ctx.recorder.event('smart-merge:latest-local-git-one-refresher', {
        seed: ctx.seed, busyGit, deadFetches, brokenFetches: brokenFetches.length, backoffGit: 0, readerFetches: dFetches.length, healedFetches, prA,
      });
      return { ok: true };
    }),
  },
  {
    id: 'SM-GH-GLOBAL-GRAPHQL-CAP',
    title: 'global GraphQL sum cap across seats and reserved lanes blocks reads once reached while writes and REST still pass',
    devices: [GH_GOV_DEVICE],
    run: (ctx) => withGov(ctx, async (d) => {
      const root = d.tmp();
      const globalCap = 6 + (ctx.seed % 4);
      const policy: GhGovernorPolicy = parseGhGovernorPolicy(
        policyText()
          .replace(/graphql_per_seat_per_hour: \d+/, 'graphql_per_seat_per_hour: 100')
          .replace(/graphql_per_actor_per_hour: \d+/, 'graphql_per_actor_per_hour: 100')
          .replace(/graphql_global_per_hour: \d+/, `graphql_global_per_hour: ${globalCap}`),
      );
      let spawned = 0;
      const okRun = (): RawGhRun => { spawned++; return { status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }; };
      const callers = [
        { seat: 'HAND-A', actor: 'seat:HAND-A' },
        { seat: 'HAND-B', actor: 'seat:HAND-B' },
        { seat: 'JUD', actor: 'seat:JUD' },
        { seat: 'OP', actor: graphRunActor('land-graph', `r${ctx.seed}`) },
        { seat: 'OP', actor: graphRunActor('release-loop', `r${ctx.seed}`) },
        { seat: 'OP', actor: 'actor:op-land-chain' },
      ];
      const preStatuses: number[] = [];
      for (let i = 0; i < globalCap; i++) {
        const who = callers[i % callers.length]!;
        const r = governGhRun({ stateRoot: root, now: () => T0 + i * 1000, seat: who.seat, actor: who.actor, policy }, ['pr', 'view', String(53000 + i)], okRun);
        preStatuses.push(r.status ?? -1);
      }
      const seatBlocked = governGhRun({ stateRoot: root, now: () => T0 + 60_000, seat: 'HAND-C', actor: 'seat:HAND-C', policy }, ['pr', 'view', '53999'], okRun);
      const laneBlocked = governGhRun({ stateRoot: root, now: () => T0 + 61_000, seat: 'OP', actor: graphRunActor('land-graph', 'r-next'), policy }, ['pr', 'list'], okRun);
      const writePasses = governGhRun({ stateRoot: root, now: () => T0 + 62_000, seat: 'HAND-C', actor: 'seat:HAND-C', policy }, ['pr', 'ready', '53999'], okRun);
      const restPasses = governGhRun({ stateRoot: root, now: () => T0 + 63_000, seat: 'HAND-C', actor: 'seat:HAND-C', policy }, ['api', 'repos/acme/widget/pulls/1'], okRun);

      ctx.recorder.event('smart-merge:gh-global-graphql-cap', {
        seed: ctx.seed,
        globalCap,
        spawned,
        seatRefused: seatBlocked.refused ?? null,
        laneRefused: laneBlocked.refused ?? null,
        writeStatus: writePasses.status,
        restStatus: restPasses.status,
      });
      if (preStatuses.some(s => s !== 0)) return fail('pre-cap', JSON.stringify(preStatuses));
      if (seatBlocked.status !== 75 || seatBlocked.refused !== 'budget' || !seatBlocked.stderr.toString().includes(`global GraphQL budget ${globalCap}/${globalCap} per hour`)) {
        return fail('seat-not-global-blocked', seatBlocked.stderr.toString());
      }
      if (laneBlocked.status !== 75 || laneBlocked.refused !== 'budget' || !laneBlocked.stderr.toString().includes(`global GraphQL budget ${globalCap}/${globalCap} per hour`)) {
        return fail('lane-not-global-blocked', laneBlocked.stderr.toString());
      }
      if (writePasses.status !== 0 || restPasses.status !== 0 || spawned !== globalCap + 2) {
        return fail('write-or-rest-blocked', JSON.stringify({ w: writePasses.status, r: restPasses.status, spawned, globalCap }));
      }
      return { ok: true };
    }),
  },
  {
    id: 'AUTOPSY-LAND-GH-ERROR',
    title: 'Bound PR-ref retries, refuse a stale landing, and recover on the next refresh cadence',
    devices: [GH_GOV_DEVICE],
    run: (ctx) => withGov(ctx, async (d) => {
      const u = makeGitUniverse(d.tmp(), { 'core.ts': 'export const core = 0;\n' });
      const policy = parseGhGovernorPolicy(policyText());
      const number = 55000 + ctx.seed;
      const branch = 'feature/refresh-recovery';
      const file = 'feature.ts';
      const head = u.pushPr(number, branch, { [file]: 'export const feature = 1;\n' }, 'feature', 'main');
      const pr: PrInfo = { number, head, base: 'main', draft: false, state: 'OPEN', title: 'Feature', author: '', files: [file], body: '' };
      const snapshot: OpenPrRecord[] = [{
        number, headRefOid: head, headRefName: branch, baseRefName: 'main', isDraft: false, state: 'OPEN',
        title: pr.title, files: [{ path: file }],
      }];
      let now = T0;
      let broken = false;
      let fetches = 0;
      const git: LocalGitRunner = (cwd, args, timeout) => {
        if (args[0] === 'fetch') {
          fetches++;
          if (broken && args.some(arg => arg.includes('refs/pull/'))) {
            return { status: 1, stdout: '', stderr: 'cannot lock ref: simulated PR-ref contention' };
          }
        }
        return defaultLocalGitRunner(cwd, args, timeout);
      };
      const q = { stateRoot: u.stateRoot, repo: u.land, now: () => now, policy, git };
      const refresh = (prs: readonly PrInfo[]) =>
        refreshLocalGitLatest(TARGET, { ...q, prNumbers: prs.map(p => p.number) });
      if (!refresh([pr]).ok) return fail('initial-refresh', 'Could not initialize local PR refs');

      const tick = () => tickLand({
        now: () => new Date(now), stateRoot: u.stateRoot, mode: 'live', slots: 1,
        listPrs: async () => [pr],
        refreshLatest: refresh,
        prNow: async n => resolveLandPrNow(n, {
          repo: { root: u.land, slug: TARGET.slug }, stateRoot: u.stateRoot, now: q.now, policy, git,
          snapshot: { fetchedAt: now, prs: snapshot, source: 'cache' },
        }),
        receipt: () => ({ dir: u.stateRoot, head, host: '', rawDir: '', focused: ['feature.test.ts'], focusedExit: 0 }),
        olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }),
        security: () => [],
        land: async fresh => {
          if (fresh.number !== number || fresh.head !== head) return { rc: 3, text: 'Unexpected PR head' };
          u.squashLandToMain(number, branch, 'land feature');
          return { rc: 0, text: 'MERGED' };
        },
        post: () => {}, record: () => {},
      });

      now += (Math.max(policy.localGitLatest.staleMaxSec, policy.localGitLatest.refreshIntervalSec) + 1) * 1000;
      broken = true;
      fetches = 0;
      const outage = await tick();
      const outageFetches = fetches;
      const refused = readLedger(u.stateRoot).filter(row => row.event === 'refused');
      const state = readLocalGitLatestState(u.stateRoot, TARGET);
      if (outage.error || outage.landed.length || refused.length !== 1 ||
          refused[0]?.cls !== 'gh-error' || refused[0]?.head !== head ||
          outageFetches !== 3 || state?.lastOkAt !== T0 || !state.lastFailure?.reason.includes('simulated PR-ref contention')) {
        return fail('outage', JSON.stringify({ outage, refused, outageFetches, state }));
      }
      now += 1;
      fetches = 0;
      const backoff = refresh([pr]);
      const backoffFetches = fetches;
      if (!backoff.ok || backoff.skipped !== 'backoff' || backoffFetches !== 0) {
        return fail('backoff', JSON.stringify({ backoff, backoffFetches }));
      }

      broken = false;
      now += policy.localGitLatest.refreshIntervalSec * 1000;
      const recovered = await tick();
      const recoveryFetches = fetches;
      if (recovered.error || recovered.landed.length !== 1 || recovered.landed[0] !== number ||
          recoveryFetches !== 1 || readLocalGitLatestState(u.stateRoot, TARGET)?.lastOkAt !== now) {
        return fail('recovery', JSON.stringify({ recovered, recoveryFetches }));
      }
      const landedFile = gitMust(u.origin, ['show', `refs/heads/main:${file}`]);
      if (landedFile !== 'export const feature = 1;') return fail('landed-file', landedFile);
      ctx.recorder.event('smart-merge:land-gh-error-recovery', {
        refusals: refused.length, outageFetches, backoffFetches, recoveryFetches, landed: recovered.landed.length,
      });
      return { ok: true };
    }),
  },
];
