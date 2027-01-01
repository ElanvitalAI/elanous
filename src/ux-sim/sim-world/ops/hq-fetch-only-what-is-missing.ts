// The review-save entry with local-only Git remotes. The wrapper records Git's actual calls, not their results.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendHotRow } from '../../../kit/feature-overlap/hot-record.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-FETCH-ONLY-WHAT-IS-MISSING',
  title: 'HQ fetches only missing PR heads',
  async run(ctx) {
    const root = join(ctx.universeRoot, `hq-fetch-${ctx.seed}`);
    const work = join(root, 'work'), hq = join(root, 'hq'), state = join(root, 'state');
    const bin = join(root, 'bin'), log = join(root, 'git.log');
    const keys = ['PATH', 'TMPDIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT', 'HQ_SIM_LOG'] as const;
    const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('/usr/bin/git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args],
        { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    try {
      mkdirSync(work, { recursive: true }); mkdirSync(bin, { recursive: true });
      git(work, 'init', '-q', '-b', 'main');
      const commit = (text: string) => { writeFileSync(join(work, 'hot.ts'), text); git(work, 'add', 'hot.ts'); git(work, 'commit', '-qm', 'fixture'); return git(work, 'rev-parse', 'HEAD'); };
      const base = commit('a\nb\nc\nd\ne\nf\n');
      const other = commit('A\nb\nc\nd\ne\nf\n'); git(work, 'update-ref', 'refs/pull/11/head', other);
      git(work, 'checkout', '-q', '--detach', base);
      const mine = commit('a\nb\nc\nd\ne\nF\n'); git(work, 'update-ref', 'refs/pull/12/head', mine);
      git(root, 'clone', '-q', '--no-checkout', work, hq);
      git(hq, 'fetch', '-q', 'origin', 'refs/pull/12/head', 'refs/pull/11/head');
      for (const [cell, pr] of [['OTHER', 11], ['MINE', 12]] as const)
        appendHotRow(state, { at: '2026-12-25T00:00:00.000Z', kind: 'actual', cell, pr, files: ['hot.ts'], registry: [] });
      const wrapper = join(bin, 'git');
      writeFileSync(wrapper, '#!/bin/sh\nprintf "%s|%s\\n" "$1" "${GIT_NO_LAZY_FETCH-unset}" >> "$HQ_SIM_LOG"\nexec /usr/bin/git "$@"\n'); chmodSync(wrapper, 0o755);
      process.env.PATH = `${bin}:${saved.PATH ?? '/usr/bin:/bin'}`;
      process.env.TMPDIR = root; process.env.GIT_CONFIG_GLOBAL = '/dev/null'; process.env.GIT_CONFIG_NOSYSTEM = '1';
      process.env.GIT_TERMINAL_PROMPT = '0'; process.env.HQ_SIM_LOG = log;
      const check = (name: string, ok: boolean, got: unknown) => { if (!ok) throw new Error(`${name}: ${JSON.stringify(got)}`); };
      const calls = () => readFileSync(log, 'utf8').trim().split('\n');
      const saveReview = () => {
        const module = join(import.meta.dir, '../../../agent-substrate/self-review-cli.ts');
        const file = join(root, 'reviews', 'pr-12.json');
        const script = `const { persistReviewedResult } = await import(process.env.SIM_REVIEW_MODULE); const head = process.env.SIM_REVIEW_HEAD; const result = {headCommit:head,currentHeadCommit:head,reviewed:true,verdict:'pass',mustFix:[],shouldFix:[]}; await persistReviewedResult({enriched:result,pinnedHead:head,pr:12,canonicalResultPath:process.env.SIM_REVIEW_FILE,normalized:{result,count:0},lessonSignal:false});`;
        const r = spawnSync(process.execPath, ['--eval', script], { cwd: hq, encoding: 'utf8', timeout: 30_000,
          env: { ...process.env, HOME: root, ELANOUS_REVIEW_PLACED: '1', ELANOUS_REVIEW_OUTBOX: state, SIM_REVIEW_MODULE: module, SIM_REVIEW_HEAD: mine, SIM_REVIEW_FILE: file } });
        if (r.status !== 0) throw new Error(`review save failed: ${r.status} ${r.stderr}`);
        return JSON.parse(readFileSync(file, 'utf8')) as { smartMergeForecast?: string };
      };
      writeFileSync(log, '');
      const existing = saveReview();
      check('existing head forecast', existing.smartMergeForecast === 'auto', existing);
      const existingFetches = calls().filter(x => x.startsWith('fetch|')).length;
      check('existing head fetch count expected 0', existingFetches === 0, calls());
      git(work, 'checkout', '-q', '--detach', other);
      const moved = commit('a\nb\nc\nd\ne\nG\n'); git(work, 'update-ref', 'refs/pull/11/head', moved);
      writeFileSync(log, '');
      const missing = saveReview();
      check('missing head forecast', missing.smartMergeForecast === 'semantic', missing);
      const missingFetches = calls().filter(x => x.startsWith('fetch|')).length;
      check('missing head fetch count expected 1', missingFetches === 1, calls());
      check('existence checks forbid lazy fetch', calls().filter(x => x.startsWith('cat-file|')).length === 2 && calls().filter(x => x.startsWith('cat-file|')).every(x => x === 'cat-file|1'), calls());
      git(work, 'update-ref', '-d', 'refs/pull/11/head');
      writeFileSync(log, '');
      const unreadable = saveReview();
      check('unreadable name is unknown', unreadable.smartMergeForecast === undefined, unreadable);
      check('unreadable name fetch count expected 0', calls().filter(x => x.startsWith('fetch|')).length === 0, calls());
      git(work, 'update-ref', 'refs/pull/11/head', moved);
      writeFileSync(log, '');
      const recovered = saveReview();
      check('review recovers after failed name read', recovered.smartMergeForecast === 'semantic', recovered);
      check('recovered head fetch count expected 0', calls().filter(x => x.startsWith('fetch|')).length === 0, calls());
      ctx.recorder.event('hq.fetch.counts', { existing: existingFetches, missing: missingFetches, unreadable, recovered });
      return { ok: true };
    } catch (e) {
      return simWorldFailure('HQ fetch promise failed', String(e));
    } finally {
      for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
