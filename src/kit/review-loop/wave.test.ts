import { expect, test } from 'bun:test';
import { memoryReviewLedgerStore, loadReviewStagePolicy, projectReviewLedger, readJudgeReview } from '../stage-ledger/review.js';
import { prepareStaticReview, staticReviewAgentOptions } from '../../worker/subagent-static-review.js';
import { runReviewWave, type ReviewerBrain, type ReviewWavePr } from './wave.js';
import { runCaptain } from '../grid/captain.js';
import { envelopeId, parseEnvelope, type WorkEnvelope } from '../grid/envelope.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const REVIEWERS: ReviewerBrain[] = [
  { id: 'codex-r', maker: 'openai' },
  { id: 'claude-r', maker: 'anthropic' },
  { id: 'gemini-r', maker: 'google' },
  { id: 'grok-r', maker: 'xai' },
];

function makeIo() {
  const loaded = loadReviewStagePolicy();
  expect(loaded.policy).not.toBeNull();
  const store = memoryReviewLedgerStore();
  return { store, io: { store, policy: loaded.policy! } };
}

test('edge: 0 PRs returns empty result with 0 done and 0 stuck', async () => {
  const { io } = makeIo();
  const res = await runReviewWave({
    prs: [],
    reviewers: REVIEWERS,
    currentHead: () => sha(1),
    reviewOnce: async () => { throw new Error('should not be called'); },
    reviewIo: io,
  });
  expect(res.results).toEqual([]);
  expect(res.done).toBe(0);
  expect(res.stuck).toBe(0);
});

test('failure is not success: unknown authorMaker, same-maker answer, incomplete review, and missing 3rd reviewer never write a passing verdict', async () => {
  const { store, io } = makeIo();
  const prs: ReviewWavePr[] = [
    { pr: 1, branch: 'b1', head: sha(1), authorMaker: '?' },
    { pr: 2, branch: 'b2', head: sha(2), authorMaker: 'openai' },
    { pr: 3, branch: 'b3', head: sha(3), authorMaker: 'openai' },
  ];
  const res = await runReviewWave({
    prs,
    reviewers: [{ id: 'claude-r', maker: 'anthropic' }, { id: 'gemini-r', maker: 'google' }],
    currentHead: (pr) => sha(pr),
    reviewIo: io,
    reviewOnce: async ({ pr, role }) => {
      if (pr === 2) {
        // Spoofed same-maker answer in answeredBy
        return {
          reviewed: true,
          verdict: 'PASS',
          coreFindings: [],
          edgeFindings: [],
          rationale: 'ok',
          answeredBy: { provider: 'openai', model: 'codex', maker: 'openai' },
        };
      }
      if (pr === 3) {
        // Disagreement between two readers, but no 3rd independent reviewer in REVIEWERS list
        return role === 'primary'
          ? { reviewed: true, verdict: 'PASS', coreFindings: [], edgeFindings: [], rationale: 'clean', answeredBy: { provider: 'anthropic', model: 'claude', maker: 'anthropic' } }
          : { reviewed: true, verdict: 'FAIL', coreFindings: ['bug'], edgeFindings: [], rationale: 'bug', answeredBy: { provider: 'google', model: 'gemini', maker: 'google' } };
      }
      throw new Error('unexpected');
    },
  });

  for (const r of res.results) {
    expect(r.verdict).toBeNull();
    expect(r.receiptWritten).toBe(false);
  }
  const proj = projectReviewLedger(store.rows);
  expect(readJudgeReview(proj, 1, sha(1))).toBeNull();
  expect(readJudgeReview(proj, 2, sha(2))).toBeNull();
  expect(readJudgeReview(proj, 3, sha(3))).toBeNull();
});

test('repeated state: running the same wave twice in a row does not lose records or corrupt the ledger', async () => {
  const { store, io } = makeIo();
  const pr: ReviewWavePr = { pr: 42, branch: 'b42', head: sha(42), authorMaker: 'openai' };
  const runOnce = () => runReviewWave({
    prs: [pr],
    reviewers: REVIEWERS,
    currentHead: () => sha(42),
    reviewIo: io,
    reviewOnce: async ({ reviewer }) => ({
      reviewed: true,
      verdict: 'PASS',
      coreFindings: [],
      edgeFindings: [],
      rationale: 'ok',
      answeredBy: { provider: reviewer.maker, model: reviewer.id, maker: reviewer.maker },
    }),
  });

  const first = await runOnce();
  const second = await runOnce();
  expect(first.results[0]?.receiptWritten).toBe(true);
  expect(second.results[0]?.receiptWritten).toBe(true);
  const proj = projectReviewLedger(store.rows);
  const view = readJudgeReview(proj, 42, sha(42));
  expect(view?.verdict).toBe('PASS');
});

test('subagent static review refuses same maker and strips GitHub credentials', async () => {
  await expect(prepareStaticReview(
    { verb: 'review', targetSha: sha(7), pr: 7, authorMaker: 'openai', reviewerMaker: 'OpenAI' },
    { acquire: async (targetSha) => ({ targetSha, readOnly: true, sharedHit: true, readGit: async () => '', release: async () => {} }) },
    () => {},
  )).rejects.toThrow(/different from authorMaker/);

  const scope = await prepareStaticReview(
    { verb: 'review', targetSha: sha(7), pr: 7, authorMaker: 'openai', reviewerMaker: 'anthropic' },
    { acquire: async (targetSha) => ({ targetSha, readOnly: true, sharedHit: true, readGit: async () => 'x', release: async () => {} }) },
    () => {},
  );
  const opts = staticReviewAgentOptions({
    definition: { name: 'r', systemPrompt: 's', tools: ['Bash'] },
    prompt: 'p',
    env: { GH_TOKEN: 'secret', GITHUB_TOKEN: 'secret2', PATH: '/bin' },
  }, scope);
  expect(opts.env).toEqual({ PATH: '/bin' });
  await scope.release();
});

test('static review strips credentials and refuses unlisted tools', async () => {
  const scope = await prepareStaticReview(
    { verb: 'review', targetSha: sha(8) },
    { acquire: async (targetSha) => ({ targetSha, readOnly: true, sharedHit: false, readGit: async () => 'tree', release: async () => {} }) },
    () => {},
  );
  const opts = staticReviewAgentOptions({
    definition: { name: 'r', systemPrompt: 's' },
    env: { GH_TOKEN: 'secret', PATH: '/bin' },
  }, scope);
  expect(opts.env).toEqual({ PATH: '/bin' });
  expect(await opts.dispatchTool('SnapshotRead', { operation: 'tree' })).toBe('tree');
  await expect(opts.onUnlistedTool('Bash', {})).rejects.toThrow(/EACCES/);
  expect(scope.finish(true, '{"verdict":"pass","findings":[]}').ok).toBe(false);
  await scope.release();
});

test('fleet.ts stays decoupled from wave.ts so the desktop app never pulls in grid', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const fleetSource = readFileSync(resolve(import.meta.dir, 'fleet.ts'), 'utf8');
  const imports = new Bun.Transpiler({ loader: 'ts' }).scanImports(fleetSource).map((entry) => entry.path);
  expect(imports.some((spec) => spec.includes('wave') || spec.includes('grid'))).toBe(false);
});

test('the desktop walk from fleet.ts reaches neither the grid nor the sim command', () => {
  const { existsSync, readFileSync } = require('node:fs') as typeof import('node:fs');
  const { dirname, join, relative, resolve, sep } = require('node:path') as typeof import('node:path');
  const repo = resolve(import.meta.dir, '../../..');
  const entry = 'src/kit/review-loop/fleet.ts';
  const forbidden = [/^src\/kit\/grid\//, /^src\/cli\/(sim-cli|fleet-union-cli)\.ts$/, /^src\/kit\/review-loop\/wave\.ts$/];
  const ts = new Bun.Transpiler({ loader: 'ts' });
  const tsx = new Bun.Transpiler({ loader: 'tsx' });
  const seen = new Set<string>([entry]);
  const queue = [entry];
  const hits: string[] = [];
  for (let file = queue.shift(); file; file = queue.shift()) {
    if (!/\.tsx?$/.test(file)) continue;
    const text = readFileSync(join(repo, file), 'utf8');
    const body = text.startsWith('#!') ? text.slice(text.indexOf('\n') + 1) : text;
    for (const { path } of (file.endsWith('x') ? tsx : ts).scanImports(body)) {
      if (!path.startsWith('.')) continue;
      const base = resolve(repo, dirname(file), path);
      const stem = base.replace(/\.js$/, '');
      const hit = [`${stem}.ts`, `${stem}.tsx`, join(base, 'index.ts')].find((candidate) => existsSync(candidate));
      const next = hit && relative(repo, hit).split(sep).join('/');
      if (!next || seen.has(next)) continue;
      seen.add(next);
      if (forbidden.some((rule) => rule.test(next))) hits.push(`${file} -> ${next}`);
      queue.push(next);
    }
  }
  expect(seen.size).toBeGreaterThan(5);
  expect(hits).toEqual([]);
});

test('all 7 verbs and all 3 work types route through the captain', async () => {
  const sevenVerbs = ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember'] as const;
  const workTypes = ['code', 'document', 'data'] as const;
  const verbEnvelopes: WorkEnvelope[] = sevenVerbs.map((verb, i) => {
    const parsed = parseEnvelope({
      schema: 'grid-envelope@1',
      kind: `verb-${verb}`,
      verb,
      gives: workTypes[i % workTypes.length]!,
      do: `Execute ${verb} work.`,
      done: [{ id: 'D1', text: `${verb} done` }],
      inputs: [],
      write: [],
      skills: [],
      brain: 'standard',
      limits: { minutes: 5, gb: 1, tries: 1 },
      result: 'ok',
      never: ['Do not leak secrets.'],
      ask: 'none',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.errors.join('; '));
    return parsed.envelope;
  });
  const routedVerbs: string[] = [];
  const verbRun = await runCaptain({
    lease: { batch: 'seven-verbs', captain: 'wave-captain', until: Date.now() + 60_000, envelopes: verbEnvelopes },
    places: 7,
    now: Date.now,
    renew: () => Date.now() + 60_000,
    settle: (r) => (r.complete ? 'taken' : 'stuck'),
    batch: async (group) => group.map((e) => {
      routedVerbs.push(`${e.verb}:${e.gives}`);
      return { envelope: envelopeId(e), reply: `GRID_RECEIPT ${envelopeId(e)}\nD1 proven routed\nGRID_END` };
    }),
  });
  expect(verbRun.done).toBe(7);
  expect(routedVerbs).toHaveLength(7);
  expect(new Set(routedVerbs.map((row) => row.split(':')[1])).size).toBe(3);
});


test('the desktop composition root does not import review-loop wave, grid, or sim command', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const { resolve } = require('node:path') as typeof import('node:path');
  const slash = String.fromCharCode(47);
  const desktopMain = ['..', '..', '..', 'apps', 'desktop', 'src', 'main.ts'].join(slash);
  const source = readFileSync(resolve(import.meta.dir, desktopMain), 'utf8');
  const imports = new Bun.Transpiler({ loader: 'ts' }).scanImports(source).map((entry) => entry.path);
  expect(imports.length).toBeGreaterThan(20);
  const forbidden = ['review-loop' + slash + 'wave', 'kit' + slash + 'grid', 'cli' + slash + 'sim-cli', 'cli' + slash + 'fleet-union-cli'];
  expect(imports.some((spec) => forbidden.some((part) => spec.includes(part)))).toBe(false);
});
