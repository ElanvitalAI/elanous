import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deepStrictEqual, equal } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

const REPO = 'joosung80/elanous-agent';
type Answer = { status: number | null; stdout: string; stderr: string };
const said = (stdout: string): Answer => ({ status: 0, stdout, stderr: '' });
const run = (args: string[]): Answer => { const r = spawnSync('git', args, { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };

/** 출처: 12-23 11:00–11:23 KST — reviews asked GitHub 523 times for single files and spent the hourly count that landing also needs. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-READS-LOCAL-GIT', title: 'A review reads the files of exactly the reviewed head from local git and asks GitHub only when that head is not here',
  async run(ctx) {
    const prev = process.env.ELANOUS_STATE_DIR, configDir = getElanousConfigDirOverride(), configSource = getElanousConfigDirOverrideSource();
    const base = join(ctx.universeRoot, 'git'); rmSync(base, { recursive: true, force: true }); mkdirSync(base, { recursive: true });
    const origin = join(base, 'origin'), clone = join(base, 'clone');
    const git = (cwd: string, ...args: string[]): string => { const r = run(['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args]); equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    const commit = (text: string): string => { writeFileSync(join(origin, 'a.ts'), text); git(origin, 'add', '-A'); git(origin, 'commit', '-qm', text); return git(origin, 'rev-parse', 'HEAD'); };
    mkdirSync(origin); git(origin, 'init', '-q', '-b', 'feature'); git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    const old = commit('OLD');
    git(base, 'clone', '-q', origin, clone);
    symlinkSync('a.ts', join(origin, 'link.ts'));
    const head = commit('REVIEWED');
    const diff = ['a.ts', 'gone.ts', 'link.ts'].map(f => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -1 +1 @@\n-x\n+y\n`).join('');

    const review = async (name: string, at: string, answer: (args: string[]) => Answer) => {
      const root = join(ctx.universeRoot, name); rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
      process.env.ELANOUS_STATE_DIR = root; setElanousConfigDir(root);
      const asked: string[] = []; let shown: unknown;
      const deps: SelfReviewCliDeps = {
        gh: args => {
          const file = /\/contents\/(.+)\?ref=(.+)$/.exec(args[1] ?? '');
          if (file) { asked.push(`${file[1]}@${file[2] === at}`); return file[1] === 'gone.ts' ? { status: 1, stdout: '', stderr: 'HTTP 404' } : said('FROM GITHUB'); }
          if (args[1] === 'diff' || args[1]?.includes('/compare/')) return said(diff);
          if (args[0] === 'pr') return said(JSON.stringify({ number: 5504, title: 'Fix', body: '', state: 'OPEN', headRefOid: at, headRefName: 'feature', baseRefName: 'main', baseRefOid: old,
            isCrossRepository: false, headRepository: { name: 'elanous-agent', nameWithOwner: REPO }, headRepositoryOwner: { login: 'joosung80' }, url: `https://github.com/${REPO}/pull/5504` }));
          return { status: 1, stdout: '', stderr: 'not found' };
        },
        git: args => args[0] === 'ls-remote' ? said(`${at}\trefs/heads/feature\n`) : answer(args[0] === '-C' ? args : ['-C', clone, ...args]), reviewRepositoryPath: clone,
        reviewPullRequest: async (input, llm) => { shown = input.reviewerContext; await llm('review'); return { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [] }; },
        makeApiLlm: (model, options) => async () => { options?.onResolved?.('fake', model); return 'ok'; },
        makeAcpLlm: () => async () => 'ok', renderReview: () => '', registerSink: async () => {}, log: () => {}, info: () => {}, print: () => {},
        error: () => {}, now: () => Date.now(), envModel: () => 'fake', lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
      };
      const out = await runSelfReviewCliCommand(['5504'], { reviewerMix: null, json: true, noContextPack: true }, deps);
      const row = out.results[0] as unknown as Record<string, unknown> | undefined;
      return { asked, shown, failed: row?.reviewerContextFailures };
    };
    const local = [{ label: 'a.ts', body: 'REVIEWED' }, { label: 'link.ts', body: 'FROM GITHUB' }];
    const github = [{ label: 'a.ts', body: 'FROM GITHUB' }, { label: 'link.ts', body: 'FROM GITHUB' }];
    const missing = [{ path: 'gone.ts', kind: 'missing' }];
    try {
      // The checkout still stands on the old commit and has never seen the reviewed one: it is fetched by its name, and that text is shown.
      equal(git(clone, 'show', 'HEAD:a.ts'), 'OLD');
      deepStrictEqual(await review('fetched', head, run), { asked: ['link.ts@true'], shown: local, failed: missing });
      // Now it is here, and the source repository is not needed any more.
      git(clone, 'remote', 'set-url', 'origin', join(base, 'nowhere'));
      deepStrictEqual(await review('here', head, run), { asked: ['link.ts@true'], shown: local, failed: missing });
      // A newer head that cannot be fetched: every file comes from GitHub at that head, none from an older commit.
      const newer = commit('NEWER');
      deepStrictEqual(await review('not-here', newer, run), { asked: ['a.ts@true', 'gone.ts@true', 'link.ts@true'], shown: github, failed: missing });
      // A git that answers with another commit is not believed.
      deepStrictEqual(await review('other-commit', newer, args => args.includes('rev-parse') ? said(`${head}\n`) : run(args)),
        { asked: ['a.ts@true', 'gone.ts@true', 'link.ts@true'], shown: github, failed: missing });
      return { ok: true };
    } finally {
      if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
      if (configDir) setElanousConfigDir(configDir, configSource); else resetElanousConfigDir();
    }
  },
}];
