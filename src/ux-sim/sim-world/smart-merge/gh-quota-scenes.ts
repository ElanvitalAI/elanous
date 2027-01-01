// SIM-WORLD smart-merge · GH-QUOTA-BURN-1204 (0.4.5 P0 · 12-04 06:10 KST GitHub REST core 0/5000 · pregates went
// INPUT_OR_TRANSPORT_RED · fleet PR census ≈ 400 REST per child PR). Device = GH-GOVERNOR-WORLD (temp roots) ⊕ a real git world:
// a bare «GitHub» repo (refs/heads/main · refs/pull/7/head) and a clone whose origin URL is github.com/acme/widget, rewritten to
// the bare repo by url.insteadOf — so ls-remote / fetch run the real git protocol with no network. GitHub's counter is a scene
// value behind the real rate-window reader (currentRateWindow · file in the state root).
// Expected values are literals from the scene (file names · outcomes · call counts), never re-derived from src/kit.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { activeCooldown, ghGovernorPolicyPath, governGhRun, observeGhCall, classifyGhCall, parseGhGovernorPolicy, type GovernorDeps, type RawGhRun } from '../../../kit/gh-governor/index.js';
import { currentRateWindow, rateGate } from '../../../kit/gh-governor/rate-window.js';
import { localGhAnswer, snapshotFileOpenPrs } from '../../../kit/gh-proxy/local-answer.js';
import { snapshotViewPrs } from '../../../kit/gh-proxy/view-prs.js';
import { appendLedger, ledgerPath } from '../../../kit/gh-governor/index.js';
import { readAuthorSource } from '../../../kit/review-mix/author.js';
import type { SnapshotRun } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { gitLocalPatch, readOpenPrs, type SharedOpenPr } from '../../../pr-tool/census.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import { GH_GOV_DEVICE, type GhGovDevice } from './gh-governor-scenes.js';
import { ghPrVerbsScene } from './gh-pr-verbs-scene.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-03T21:10:00.000Z'); // 06:10 KST — the measured exhaustion
const RESET_SEC = Math.floor(Date.parse('2026-12-03T21:27:31.000Z') / 1000); // 06:27:31 KST — GitHub's reset that morning
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const git = (cwd: string, ...args: string[]) => {
  // git-spawn-allow: SIM fixture — builds the scene's bare «GitHub» and its clone in a temp root
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 's', GIT_AUTHOR_EMAIL: 's@x', GIT_COMMITTER_NAME: 's', GIT_COMMITTER_EMAIL: 's@x', GIT_CONFIG_NOSYSTEM: '1' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** bare «GitHub» + a clone whose origin is https://github.com/acme/widget.git (insteadOf → the bare repo). */
function world(root: string): { clone: string; base: string; head: string } {
  const bare = join(root, 'github.git'); const seed = join(root, 'seed'); const clone = join(root, 'clone');
  git(root, 'init', '-q', '--bare', bare);
  git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  mkdirSync(seed); git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'README.md'), 'widget\n'); git(seed, 'add', '.'); git(seed, 'commit', '-q', '-m', 'base');
  const base = git(seed, 'rev-parse', 'HEAD');
  git(seed, 'checkout', '-q', '-b', 'feature');
  mkdirSync(join(seed, 'src')); writeFileSync(join(seed, 'src', 'feature.ts'), 'export const f = 1;\n');
  git(seed, 'add', '.'); git(seed, 'commit', '-q', '-m', 'feature');
  const head = git(seed, 'rev-parse', 'HEAD');
  git(seed, 'push', '-q', bare, 'main:refs/heads/main', 'feature:refs/pull/7/head');
  git(root, 'clone', '-q', bare, clone);
  git(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/widget.git');
  git(clone, 'config', `url.${bare}.insteadOf`, 'https://github.com/acme/widget.git');
  return { clone, base, head };
}

export const ghQuotaScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SM-GH-REST-QUOTA-ZERO',
    title: 'GitHub REST core 0/5000 → reads answer from git / the shared snapshot (0 GitHub calls) · REST writes HOLD (exit 75, never red) and pass after the reset · GraphQL untouched · a primary hit holds only its kind',
    devices: [GH_GOV_DEVICE],
    run: async (ctx) => {
      const d = ctx.device<GhGovDevice>(GH_GOV_DEVICE);
      try {
        const root = d.tmp(); const state = join(root, 'state'); mkdirSync(state, { recursive: true });
        const w = world(root);
        const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(REPO), 'utf8'));
        if (!policy.rateWindow) return fail('policy', 'rate_window section missing from graphs/policies/gh-governor.yaml');
        let now = T0 + (ctx.seed % 5) * 1000;
        let coreRemaining = 0; let fetches = 0;
        const counter = () => { fetches++; return JSON.stringify({ resources: { core: { limit: 5000, remaining: coreRemaining, reset: RESET_SEC }, graphql: { limit: 5000, remaining: 4542, reset: RESET_SEC + 1800 } } }); };
        const gov: GovernorDeps = { stateRoot: state, now: () => now, seat: 'HAND-7', policy, rateWindow: () => currentRateWindow(state, now, policy.rateWindow!, counter), refreshRateWindow: () => currentRateWindow(state, now, policy.rateWindow!, counter, true) };
        const github: string[] = [];
        const exec = (args: string[]) => (): RawGhRun => { github.push(args.slice(0, 2).join(' ')); return { status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }; };

        // ① reads from git and the shared snapshot — no GitHub call at all
        mkdirSync(join(state, 'gh-governor'), { recursive: true });
        writeFileSync(join(state, 'gh-governor', 'open-prs-acme_widget.json'), JSON.stringify({ v: 1, slug: 'acme/widget', fetchedAt: now, prs: [
          { number: 7, headRefOid: w.head, headRefName: 'feature', baseRefName: 'main', isDraft: false, state: 'OPEN', title: 'feat: widget', body: '', updatedAt: '2026-12-03T20:00:00Z', labels: [], files: [{ path: 'src/feature.ts' }] },
        ] }));
        const openPrs = snapshotFileOpenPrs(state, now, 900_000);
        const names = localGhAnswer(['pr', 'diff', '7', '--name-only', '-R', 'acme/widget'], w.clone, { openPrs });
        const mb = localGhAnswer(['api', `repos/acme/widget/compare/${w.base}...${w.head}`, '--jq', '.merge_base_commit.sha'], w.clone, { openPrs });
        const one = localGhAnswer(['pr', '7'], w.clone, { openPrs });
        const gone = localGhAnswer(['pr', '8'], w.clone, { openPrs });
        const censusCalls: string[] = [];
        const inventory = readOpenPrs((cmd, args) => { censusCalls.push(`${cmd} ${args.slice(0, 2).join(' ')}`); return { ok: false, out: '', err: 'HTTP 403: API rate limit exceeded' }; },
          { cwd: w.clone, candidateFiles: ['src/feature.ts'], sharedOpenPrs: () => (openPrs(w.clone, 'acme/widget') ?? []) as readonly SharedOpenPr[], localPatch: gitLocalPatch });
        // ② REST read and REST write while the counter says 0 → HOLD, GitHub never asked
        const restRead = governGhRun(gov, ['api', 'repos/acme/widget/pulls/7'], exec(['api', 'files']));
        const restWrite = governGhRun(gov, ['api', '-X', 'POST', 'repos/acme/widget/issues/7/labels', '-f', 'labels[]=ready'], exec(['api', 'labels']));
        const gqlRead = governGhRun(gov, ['pr', 'view', '7', '--json', 'state'], exec(['pr', 'view']));
        // ③ after GitHub's reset the same write passes
        now = RESET_SEC * 1000 + 1_000; coreRemaining = 5000;
        const afterReset = governGhRun(gov, ['api', '-X', 'POST', 'repos/acme/widget/issues/7/labels', '-f', 'labels[]=ready'], exec(['api', 'labels']));
        // ④ a primary REST hit seen on a call → REST holds until GitHub's reset; no global cooldown, GraphQL still passes
        observeGhCall(gov, classifyGhCall(['api', 'repos/acme/widget/pulls']), { exitCode: 1, output: 'gh: API rate limit exceeded for user ID 19355785. (HTTP 403)' });
        const afterHit = governGhRun(gov, ['api', 'repos/acme/widget/pulls/7/files'], exec(['api', 'files']));
        const gqlAfterHit = governGhRun(gov, ['pr', 'view', '7', '--json', 'state'], exec(['pr', 'view']));
        const cooldown = activeCooldown({ stateRoot: state, now: () => now });
        // ⑤ fleet pacing on GitHub's counter: 10 min into the hour with 3000 spent (allowed 5000×1/6 + 1000 = 1833) → reads hold, writes pass
        const paceW = { at: now, core: { limit: 5000, remaining: 2000, reset: Math.floor(now / 1000) + 3000 }, graphql: null };
        const paceRead = rateGate(paceW, 'rest', false, now, policy.rateWindow!);
        const paceWrite = rateGate(paceW, 'rest', true, now, policy.rateWindow!);
        ctx.recorder.event('smart-merge:gh-rest-quota-zero', {
          names: names?.stdout.toString() ?? null, mb: mb?.stdout.toString().trim() ?? null, census: inventory.status, censusCalls, github, fetches,
          restRead: [restRead.status, restRead.refused ?? null], restWrite: [restWrite.status, restWrite.refused ?? null], afterReset: afterReset.status, afterHit: [afterHit.status, afterHit.refused ?? null],
        });
        if (names?.status !== 0 || names.stdout.toString() !== 'src/feature.ts\n') return fail('local-pr-diff', JSON.stringify(names && names.stdout.toString()));
        if (mb?.stdout.toString().trim() !== w.base) return fail('local-compare', JSON.stringify(mb && mb.stdout.toString()));
        if (one?.status !== 0 || JSON.parse(one.stdout.toString()).headRefOid !== w.head || gone?.status !== 1) return fail('cache-pr', JSON.stringify([one?.status, gone?.status]));
        if (inventory.status !== 'checked' || censusCalls.length !== 0 || inventory.prs[0]?.hunks?.[0]?.path !== 'src/feature.ts') return fail('census', JSON.stringify({ inventory, censusCalls }));
        if (restRead.status !== 75 || restRead.refused !== 'cooldown' || !restRead.stderr.toString().includes('HOLD api rest · GitHub REST core quota 0/5000 until reset 06:27 KST')) return fail('rest-read-hold', restRead.stderr.toString());
        if (restWrite.status !== 75 || !restWrite.stderr.toString().includes('not a failure')) return fail('rest-write-hold', restWrite.stderr.toString());
        if (gqlRead.status !== 0) return fail('graphql-blocked', gqlRead.stderr.toString());
        if (afterReset.status !== 0) return fail('after-reset', afterReset.stderr.toString());
        if (afterHit.status !== 75 || afterHit.refused !== 'cooldown' || gqlAfterHit.status !== 0 || cooldown !== null) return fail('primary-hit', JSON.stringify([afterHit.status, gqlAfterHit.status, cooldown]));
        if (!paceRead.hold || !paceRead.what.includes('spent 3000/5000 ahead of the hour\'s pace (1833 allowed now') || paceWrite.hold) return fail('pace', JSON.stringify([paceRead, paceWrite]));
        return github.join('|') === 'pr view|api labels|pr view' ? { ok: true } : fail('github-calls', JSON.stringify(github));
      } finally { d.disposeAll(); }
    },
  },
  {
    id: 'SM-GH-GRAPHQL-REFUSAL-KEEPS-REST',
    title: 'GH-GRAPHQL-REFUSAL-KEEPS-REST: GitHub refuses one GraphQL call while its counter has calls left → GraphQL rests, REST goes on and a review still learns its author · refused again rests longer · answered forgets it · a secondary limit holds both',
    devices: [GH_GOV_DEVICE],
    run: async (ctx) => {
      const d = ctx.device<GhGovDevice>(GH_GOV_DEVICE);
      try {
        const state = d.tmp(); let now = T0 + ctx.seed * 1000;
        const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(REPO), 'utf8'));
        const reset = Math.floor(now / 1000) + 1800;
        const counter = () => JSON.stringify({ resources: { core: { limit: 5000, remaining: 4219, reset }, graphql: { limit: 5000, remaining: 3759, reset } } });
        const gov: GovernorDeps = { stateRoot: state, now: () => now, seat: 'OP', policy, rateWindow: () => currentRateWindow(state, now, policy.rateWindow!, counter), refreshRateWindow: () => currentRateWindow(state, now, policy.rateWindow!, counter, true) };
        // GitHub's words of 12-23 09:13, with a made-up user.
        const refusal = 'GraphQL: API rate limit already exceeded for user ID 101.';
        let graphql = refusal; const github: string[] = [];
        const gh = (args: string[]) => {
          const r = governGhRun(gov, args, () => {
            github.push(args.slice(0, 2).join(' '));
            if (args[0] === 'pr') return graphql ? { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(`${graphql}\n`) } : { status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) };
            return { status: 0, stderr: Buffer.alloc(0), stdout: Buffer.from(args[1]!.includes('/commits') ? JSON.stringify([{ commit: { message: 'change' } }]) : JSON.stringify({ title: 't', body: '', head: { ref: 'OP/x', sha: 'a'.repeat(40) } })) };
          });
          return { ok: r.status === 0, stdout: r.stdout, held: r.refused === 'cooldown', words: r.stderr.toString() };
        };
        const heldSec = () => { const c = activeCooldown(gov, 'graphql'); return c ? Math.round((c.until - now) / 1000) : 0; };
        gh(['pr', 'view', '7']);                              // the refusal comes from a GraphQL call; the review itself asks REST
        const review = readAuthorSource(7, gh), first = heldSec();
        const second = readAuthorSource(8, gh);               // GraphQL is resting: not asked, REST answers
        const all = activeCooldown(gov);
        now += first * 1000 + 1; gh(['pr', 'view', '7']); const longer = heldSec();   // the probe is refused again
        now += longer * 1000 + 1; graphql = '';
        // Two callers at the moment the hold ends: the second asks while the first is still at GitHub, after an older call of the same process was answered.
        const during: { rival?: boolean } = {};
        const probe = governGhRun(gov, ['pr', 'view', '7'], () => { observeGhCall(gov, classifyGhCall(['pr', 'view', '6']), { exitCode: 0, output: '{}' }); during.rival = gh(['pr', 'view', '8']).held; github.push('pr view'); return { status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }; });
        // While another process asks, however long it takes, the answer to an older call lets nobody else through; a process that is gone does.
        const probeOf = (pid: number) => writeFileSync(join(state, 'gh-governor', 'cooldown-graphql.json'), JSON.stringify({ until: now + 600_000, at: now, durationSec: 15, reason: '', firstHitBy: 'x', label: 'pr view', hits: 1, probe: pid }));
        probeOf(1); observeGhCall(gov, classifyGhCall(['pr', 'view', '9']), { exitCode: 0, output: '{}' }); now += 60_000;
        const others = [gh(['pr', 'view', '9']).held]; probeOf(2 ** 30); others.push(gh(['pr', 'view', '9']).held);
        // A refusal that comes while an older call is still under way: the older call's answer must not forget it.
        const older = governGhRun(gov, ['pr', 'view', '9'], () => { observeGhCall(gov, classifyGhCall(['pr', 'view', '10']), { exitCode: 1, output: refusal }); return { status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }; });
        const kept = older.status === 0 && heldSec() === 15; now += 15_001; gh(['pr', 'view', '7']);
        graphql = refusal; gh(['pr', 'view', '7']); const fresh = heldSec();          // answered in between: short again
        graphql = 'You have exceeded a secondary rate limit.'; now += fresh * 1000 + 1; gh(['pr', 'view', '7']);
        const secondary = gh(['api', 'repos/{owner}/{repo}/pulls/7']);
        // The same refusal written into the shared file by an older build holds GraphQL only. Any other reason holds both, and so does a REST counter that is low or unread.
        now += 3600_000; graphql = '';
        const olderBuild = (reason: string, left: number | null = 4219) => {
          writeFileSync(join(state, 'gh-governor', 'rate-window.json'), JSON.stringify({ at: now, core: left === null ? null : { limit: 5000, remaining: left, reset: Math.floor(now / 1000) + 1800 }, graphql: null }));
          writeFileSync(join(state, 'gh-governor', 'cooldown.json'), JSON.stringify({ until: now + 480_000, at: now, durationSec: 480, reason, firstHitBy: 'x', label: 'pr view', hits: 4 }));
          return [gh(['api', 'repos/{owner}/{repo}/pulls/7']).held, gh(['pr', 'view', '7']).held]; };
        const mixed = [olderBuild(`${refusal} · possible raw-gh bypass gap: 235`), olderBuild('GraphQL: You have exceeded a secondary rate limit.'), olderBuild(''), olderBuild('API rate limit exceeded'),
          olderBuild(refusal, 499), olderBuild(refusal, null)];
        // A REST call that was under way when the older build wrote its row comes back with a secondary limit: from then on both wait.
        const underWay = olderBuild(refusal);
        observeGhCall(gov, classifyGhCall(['api', 'repos/{owner}/{repo}/pulls/7']), { exitCode: 1, output: 'HTTP 403: You have exceeded a secondary rate limit.' });
        const after = [underWay, [gh(['api', 'repos/{owner}/{repo}/pulls/7']).held, gh(['pr', 'view', '7']).held], activeCooldown(gov)!.until >= now + 480_000];
        const rows = readFileSync(ledgerPath(state, now), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { o: string; x?: string });
        const seen = { branch: [review?.branch, second?.branch], first, longer, fresh, all: all !== null, probe: probe.status === 0, rival: during.rival, others, kept, secondary: secondary.held, mixed, after, asked: github.filter(c => c === 'pr view').length, words: rows.find(r => r.o === 'rate-limited')?.x };
        ctx.recorder.event('smart-merge:gh-graphql-refusal', seen);
        const want = { branch: ['OP/x', 'OP/x'], first: 15, longer: 30, fresh: 15, all: false, probe: true, rival: true, others: [true, false], kept: true, secondary: true, mixed: [[false, true], [true, true], [true, true], [true, true], [true, true], [true, true]], after: [[false, true], [true, true], true], asked: 7, words: refusal };
        return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : fail('graphql-refusal', JSON.stringify({ seen, want }));
      } finally { d.disposeAll(); }
    },
  },
  ghPrVerbsScene,
  {
    id: 'SM-GH-PR-VIEW-SNAPSHOT',
    title: 'GH-PRVIEW-LOCAL-1206: gh pr view --json from the shared snapshot (0 GitHub) · head from git ls-remote · stale → one refresh for every reader · actor budget spent (governor REFUSES the read) → a land/pregate still gets head·branch from the stale snapshot ⊕ git',
    devices: [GH_GOV_DEVICE],
    run: async (ctx) => {
      const d = ctx.device<GhGovDevice>(GH_GOV_DEVICE);
      try {
        const root = d.tmp(); const state = join(root, 'state'); mkdirSync(join(state, 'gh-governor'), { recursive: true });
        const w = world(root);
        const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(REPO), 'utf8'));
        let now = T0 + (ctx.seed % 5) * 1000;
        const row = (head: string) => ({ number: 7, headRefOid: head, headRefName: 'feature', baseRefName: 'main', isDraft: true, state: 'OPEN', title: 'feat: widget', body: 'b', author: { login: 'acme' }, createdAt: '2026-12-03T20:00:00Z', labels: [], files: [{ path: 'src/feature.ts' }] });
        const snapFile = join(state, 'gh-governor', 'open-prs-acme_widget.json');
        const writeSnap = (fetchedAt: number, head: string) => writeFileSync(snapFile, JSON.stringify({ v: 1, slug: 'acme/widget', fetchedAt, prs: [row(head)] }));
        const lists: string[] = []; let refuse = false;
        const run = (args: string[]): SnapshotRun => {
          lists.push(args.slice(0, 2).join(' '));
          if (refuse) return { ok: false, exitCode: 75, stdout: '', stderr: '[gh-governor] REFUSED pr list · actor budget 400/400', refused: 'budget' };
          return { ok: true, exitCode: 0, stdout: JSON.stringify([row(w.head)]), stderr: '' };
        };
        const gov = { stateRoot: state, now: () => now, policy };
        const view = (...a: string[]) => localGhAnswer(['pr', 'view', '7', ...a], w.clone, { viewPrs: snapshotViewPrs(gov, run) });
        // ① fresh snapshot (10 s old) → answered, no GitHub call; the head is GitHub's ref via git even when the row is older
        writeSnap(now - 10_000, '0'.repeat(40));
        const fresh = view('--json', 'state,isDraft,headRefOid,baseRefName,title,body', '-R', 'acme/widget');
        const jq = view('--json', 'baseRefName', '--jq', '.baseRefName');
        const baseOid = view('--json', 'baseRefOid,headRefOid');
        const files = view('--json', 'files');               // not a snapshot field → GitHub
        const other = localGhAnswer(['pr', 'view', '8', '--json', 'state'], w.clone, { viewPrs: snapshotViewPrs(gov, run) }); // not open → GitHub
        const listsAfterFresh = lists.length;
        // ② stale (ttl + 1 s) → ONE refresh, then the next reader inside ttl reads the file
        now += (policy.snapshot.ttlSec + 1) * 1000;
        const refreshed = view('--json', 'state');
        const again = view('--json', 'title');
        const listsAfterRefresh = lists.length;
        // ③ ttl passed again and the governor refuses the refresh (actor cap spent — the YAML's number, 400 on 12-06 12:26): stable fields still answer, volatile ones go to GitHub
        now += (policy.snapshot.ttlSec + 1) * 1000; refuse = true;
        for (let i = 0; i < policy.budget.graphqlPerActorPerHour; i++) appendLedger({ stateRoot: state, now: () => now - 60_000 }, { s: 'OP', a: 'pane:sim', k: 'graphql', w: 0, l: 'pr view', o: 'ok' });
        const refused = governGhRun({ stateRoot: state, now: () => now, seat: 'OP', actor: 'pane:sim', policy }, ['pr', 'view', '7', '--json', 'headRefOid'], () => ({ status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }));
        const stableHead = view('--json', 'headRefName,headRefOid', '-R', 'acme/widget');
        const staleState = view('--json', 'state');
        const parse = (a: ReturnType<typeof view>) => a ? JSON.parse(a.stdout.toString()) : null;
        ctx.recorder.event('smart-merge:gh-pr-view-snapshot', { lists, fresh: fresh?.label ?? null, stable: stableHead?.label ?? null, refused: refused.refused ?? null });
        if (parse(fresh)?.headRefOid !== w.head || parse(fresh)?.state !== 'OPEN' || parse(fresh)?.isDraft !== true || fresh?.label !== 'local pr view') return fail('fresh', fresh?.stdout.toString() ?? 'null');
        if (Object.keys(parse(fresh)).join(',') !== 'baseRefName,body,headRefOid,isDraft,state,title') return fail('fields-sorted', fresh!.stdout.toString());
        if (jq?.stdout.toString() !== 'main\n') return fail('jq', JSON.stringify(jq?.stdout.toString()));
        if (parse(baseOid)?.baseRefOid !== w.base || parse(baseOid)?.headRefOid !== w.head) return fail('base-oid', baseOid?.stdout.toString() ?? 'null');
        if (files !== null || other !== null) return fail('not-local', JSON.stringify([files?.label, other?.label]));
        if (listsAfterFresh !== 0) return fail('fresh-no-github', JSON.stringify(lists));
        if (parse(refreshed)?.state !== 'OPEN' || parse(again)?.title !== 'feat: widget' || listsAfterRefresh !== 1) return fail('refresh-once', JSON.stringify({ lists, refreshed: refreshed?.label }));
        if (refused.status !== 75 || refused.refused !== 'budget') return fail('governor-refuses', refused.stderr.toString());
        if (parse(stableHead)?.headRefOid !== w.head || parse(stableHead)?.headRefName !== 'feature' || stableHead?.label !== 'local pr view stale') return fail('stale-stable', stableHead?.stdout.toString() ?? 'null');
        return staleState === null ? { ok: true } : fail('stale-volatile', staleState.stdout.toString());
      } finally { d.disposeAll(); }
    },
  },
];
