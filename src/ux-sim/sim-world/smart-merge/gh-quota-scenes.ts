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
import { gitLocalPatch, readOpenPrs, type SharedOpenPr } from '../../../pr-tool/census.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import { GH_GOV_DEVICE, type GhGovDevice } from './gh-governor-scenes.js';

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
        const gov: GovernorDeps = { stateRoot: state, now: () => now, seat: 'HAND-7', policy, rateWindow: () => currentRateWindow(state, now, policy.rateWindow!, counter) };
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
        const restRead = governGhRun(gov, ['api', 'repos/acme/widget/pulls/7/files'], exec(['api', 'files']));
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
];
