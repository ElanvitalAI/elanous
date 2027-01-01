import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const functions = (count: number, name = 'step'): string => Array.from({ length: count }, (_, i) => `export function ${name}${i}(n: number): number {\n  const added = n + ${i};\n  return added * 2;\n}\n`).join('\n');

/** A real repository of its own per case; only GitHub and the model are made up. */
function repository(root: string) {
  mkdirSync(root, { recursive: true });
  const raw = (args: string[]) => {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const git = (...args: string[]) => { const r = raw(args); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const write = (path: string, body: string | Buffer) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), body); };
  const commit = (message: string) => { git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.test'); git('remote', 'add', 'origin', root);
  return { root, raw, git, write, commit };
}

async function review(state: string, repo: ReturnType<typeof repository>, head: string, saved?: { head: string; finding: string }, context?: string[]) {
  mkdirSync(join(state, 'review-results'), { recursive: true });
  if (saved) writeFileSync(join(state, 'review-results', `baseline-5503-${saved.head.slice(0, 12)}.json`), JSON.stringify({
    pr: '5503', headCommit: saved.head, reviewed: true, verdict: 'fail', mustFix: [saved.finding], reviewInputChars: 3000, reviewDurationMs: 3000 }));
  const before = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE };
  process.env.ELANOUS_STATE_DIR = state; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  let prompt = '', cap: number | undefined, refusal = '';
  const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' }), main = repo.git('rev-parse', 'main');
  const deps: SelfReviewCliDeps = {
    gh(args) {
      const compare = /\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})/.exec(args[1] ?? '');
      if (compare) {
        const base = repo.git('merge-base', compare[1]!, compare[2]!);
        return ok(args.includes('Accept: application/vnd.github.diff') ? `${repo.git('diff', base, compare[2]!)}\n`
          : JSON.stringify({ status: base === compare[1] ? 'ahead' : 'diverged', merge_base_commit: { sha: base } }));
      }
      if (args[1] === 'diff') return ok(`${repo.git('diff', repo.git('merge-base', main, head), head)}\n`);
      const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
      const all: Record<string, unknown> = { title: 'Review fixture', body: '', headRefOid: head, isCrossRepository: false, headRefName: 'feature', baseRefName: 'main', baseRefOid: main,
        headRepositoryOwner: { login: 'sim' }, headRepository: { name: 'repo', nameWithOwner: 'sim/repo' }, url: 'https://github.com/sim/repo/pull/5503', state: 'OPEN', mergeCommit: null };
      return ok(JSON.stringify(Object.fromEntries(fields.filter(f => f in all).map(f => [f, all[f]]))));
    },
    git: args => args[0] === 'ls-remote' ? ok(`${head}\trefs/heads/feature\n`) : repo.raw(args),
    reviewRepositoryPath: repo.root,
    readReferencedFile: path => ({ kind: 'ok', contents: readFileSync(join(repo.root, path), 'utf8') }),
    reviewPullRequest: async (input, llm) => {
      cap = input.inputCapBytes;
      const result = await reviewPullRequest(input, async text => { prompt = text; await llm(text); return 'VERDICT: PASS\nMUST-FIX:\nSHOULD-FIX:\nREQUIREMENTS:\n- DELTA-FINDING 1: FIXED\n'; });
      refusal = result.failureReason ?? refusal;
      return result;
    },
    renderReview: () => '', makeApiLlm: (model, options) => async () => { options?.onResolved?.('sim', model); return 'ok'; },
    makeAcpLlm: () => async () => 'ok', registerSink: async () => {}, log: () => {}, info: () => {}, error: text => { refusal ||= text; }, print: () => {},
    now: () => Date.now(), envModel: () => 'sim-model-a', lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
  };
  try {
    const result = await runSelfReviewCliCommand(['5503'], { intent: 'Review the change', reviewerMix: null, json: true, noContextPack: true, ...(context ? { context } : {}) }, deps);
    return { prompt, cap, bytes: Buffer.byteLength(prompt), refusal, result: result.results[0] as Record<string, unknown> | undefined };
  } finally {
    if (before.dir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before.dir;
    if (before.source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = before.source;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-READS-OWN-LINES',
  title: 'A PR with main merged in is reviewed on its own lines, and files nobody writes are named instead of shown',
  async run(ctx) {
    const wrong: string[] = [];
    const see = (name: string, seen: Awaited<ReturnType<typeof review>>, want: { shown: string[]; absent: string[] }) => {
      const missing = want.shown.filter(text => !seen.prompt.includes(text)), extra = want.absent.filter(text => seen.prompt.includes(text));
      ctx.recorder.event('review.own-lines', { name, bytes: seen.bytes, cap: seen.cap, missing, extra });
      if (!seen.prompt || seen.cap === undefined || seen.bytes > seen.cap || missing.length || extra.length)
        wrong.push(`${name}: expected a review within ${seen.cap} bytes that shows ${JSON.stringify(want.shown)} and not ${JSON.stringify(want.absent)}, observed ${seen.bytes} bytes, missing ${JSON.stringify(missing)}, too much ${JSON.stringify(extra)}, refusal ${JSON.stringify(seen.refusal)}`);
    };

    // #62803: a change in a very large source file, then main merged in with a clash solved by hand.
    {
      const repo = repository(join(ctx.universeRoot, 'merged')), { git, write, commit } = repo;
      const big = functions(16_000);
      write('src/big.ts', big); write('src/shared.ts', 'export const shared = 1;\n'); commit('base');
      git('checkout', '-q', '-b', 'feature');
      write('src/big.ts', big.replace('const added = n + 8000;', 'const added = n + 8000 + ownChange;')); write('src/shared.ts', 'export const shared = 2; // the PR\n');
      const first = commit('the change');
      git('checkout', '-q', 'main'); write('src/shared.ts', 'export const shared = 3; // main\n'); write('src/of-main.ts', 'export const onlyOnMain = true;\n'); commit('main goes on');
      git('checkout', '-q', 'feature'); repo.raw(['merge', '-q', 'main']);
      write('src/shared.ts', 'export const shared = 5; // both\n'); const head = commit('Merge main');
      see('merged main by hand', await review(join(ctx.universeRoot, 'state-merged'), repo, head, { head: first, finding: 'src/shared.ts:1 wrong value' }),
        { shown: ['+  const added = n + 8000 + ownChange;', 'export const shared = 5; // both', 'export function step8000('], absent: ['onlyOnMain', 'export function step15999('] });
    }

    // #62787: part of the line landed through another PR, squashed; what is left brings files nobody writes.
    {
      const repo = repository(join(ctx.universeRoot, 'landed')), { git, write, commit } = repo;
      write('src/base.ts', 'export const base = 1;\n'); commit('base');
      git('checkout', '-q', '-b', 'feature');
      const landed = 'export const landedElsewhere = true;\n';
      write('src/landed.ts', landed); commit('first piece');
      write('src/own.ts', 'export const ownLine = true;\n');
      write('public/reader.mjs', `var packed="${'minifiedbody'.repeat(120_000)}";\n`);
      write('public/plain.min.js', Array.from({ length: 400 }, (_, i) => `readableLine(${i});`).join('\n'));
      write('public/letters.woff2', Buffer.from(Array.from({ length: 4_000 }, (_, i) => (i * 7) % 256)));
      write('bun.lock', '{ "lockfileVersion": 1, "packages": { "made-up-package": ["made-up-package@1.0.0"] } }\n');
      const head = commit('second piece');
      git('checkout', '-q', 'main'); write('src/landed.ts', landed); commit('first piece (#1)');
      const seen = await review(join(ctx.universeRoot, 'state-landed'), repo, head);
      see('landed elsewhere, and files nobody writes', seen, { shown: ['+export const ownLine = true;', 'readableLine(399);', '- public/reader.mjs (minified, 1440015 bytes)', '- public/letters.woff2 (font, 4000 bytes)', '- bun.lock (lock file, ', '1 of them are already on the base branch'],
        absent: ['landedElsewhere', 'minifiedbody', 'made-up-package'] });
      // The same file stays when the caller names it with --context: only what the program collected is left out.
      see('landed elsewhere, but named by the caller', await review(join(ctx.universeRoot, 'state-named'), repo, head, undefined, ['src/landed.ts']),
        { shown: ['+export const ownLine = true;', 'landedElsewhere'], absent: ['minifiedbody', 'made-up-package'] });
      const named = (seen.result?.unwrittenFiles as { path: string }[] | undefined)?.map(file => file.path).sort();
      if (JSON.stringify(named) !== JSON.stringify(['bun.lock', 'public/letters.woff2', 'public/reader.mjs'])) wrong.push(`the saved review: expected the three files left out by name, observed ${JSON.stringify(named)}`);
    }

    // A PR that changes only such a file is shown as it is: a review of nothing would be a free pass.
    {
      const repo = repository(join(ctx.universeRoot, 'lock')), { git, write, commit } = repo;
      write('bun.lock', '{ "lockfileVersion": 1 }\n'); commit('base'); git('checkout', '-q', '-b', 'feature');
      write('bun.lock', '{ "lockfileVersion": 1, "packages": { "made-up-package": [] } }\n');
      see('only a lock file', await review(join(ctx.universeRoot, 'state-lock'), repo, commit('lock')), { shown: ['made-up-package'], absent: ['Not shown, because nobody writes them'] });
    }
    return wrong.length ? simWorldFailure(wrong[0]!, wrong.join('\n')) : { ok: true };
  },
}];
