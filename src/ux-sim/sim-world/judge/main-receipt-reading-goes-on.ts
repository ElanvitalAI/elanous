import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { GitRun } from '../../../git-fs/smart-run.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { judgeCell } from '../../../judge-butler/done-when.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { readMainReceiptProof } from '../../../land-graph/main-receipt-proof.js';
import { mainReceiptForLanded } from '../../../land-graph/receipt-rules.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'MAIN-RECEIPT-READING-GOES-ON', pr = 2848;
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Main receipt reading continues across rounds', async run(ctx) {
  const root = mkdtempSync(join(process.env.TMPDIR!, 'receipt-reading-'));
  const repo = join(root, 'repo'); mkdirSync(repo);
  // This cell's 113-read fixture exercises continuation under its stated 60-call policy.
  const originalRoot = process.env.ELANOUS_RUNTIME_ROOT;
  const policy = readFileSync(join(policiesDir(), 'judging.yaml'), 'utf8').replace(/read_sec: 90/u, 'read_sec: 20').replace(/calls: 200/u, 'calls: 60').replace(/whole_log_sec: 25/u, 'whole_log_sec: 5');
  const policyRoot = join(root, 'policy'); mkdirSync(join(policyRoot, 'graphs', 'policies'), { recursive: true });
  writeFileSync(join(policyRoot, 'graphs', 'policies', 'judging.yaml'), policy);
  process.env.ELANOUS_RUNTIME_ROOT = policyRoot;
  const failures: string[] = [];
  const equal = (part: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  const git: GitRun = (args, opts) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: opts?.timeoutMs ?? 10000, maxBuffer: 16 * 1024 * 1024 });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? ''), ...((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? { timedOut: true as const } : {}) };
  };
  const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const commit = (title: string) => { run('add', '.'); run('commit', '-qm', title); return run('rev-parse', 'HEAD'); };
  try {
    run('init', '-q'); run('config', 'user.name', 'scene'); run('config', 'user.email', 'scene@example.invalid');
    run('commit', '--allow-empty', '-qm', 'base'); const base = run('rev-parse', 'HEAD'); mkdirSync(join(repo, 'src'));
    const files = Array.from({ length: 11 }, (_, i) => `src/part${i}.ts`);
    for (let i = 0; i < files.length; i++) writeFileSync(join(repo, files[i]!), `export const part${i} = ${i};\n`);
    const landing = commit('landing');
    const laterCommits: string[] = [];
    mkdirSync(join(repo, 'notes'));
    for (let i = 0; i < files.length; i++) {
      writeFileSync(join(repo, files[i]!), `export const replacement${i} = ${i};\n`);
      writeFileSync(join(repo, `notes/extra${i}.ts`), `export const extra${i} = ${i};\n`);
      if (i === 0) writeFileSync(join(repo, 'notes/another.ts'), 'export const another = 1;\n');
      laterCommits.push(commit(`replace ${i}`));
    }
    const measured = run('rev-parse', 'HEAD');
    rmSync(join(repo, files[0]!)); const missingMeasured = commit('remove one part');
    let title = 'other cell', body = '';
    const later = (commit: string) => laterCommits.includes(commit) ? { title, body } : undefined;
    const answers = new Map<string, ReturnType<GitRun>>();
    const immutableGit: GitRun = (args, opts) => { const key = JSON.stringify(args); let result = answers.get(key); if (!result) { result = git(args, opts); answers.set(key, result); } return result; };
    let referenceCalls = 0;
    const reference = readMainReceiptProof(git, pr, landing, landing, measured, later,
      { cachedRead: args => { referenceCalls++; return immutableGit(args); } });
    let reads: string[] = [];
    const deps: CollectorDeps = { cacheDir: join(root, 'cache'), merged: new Map([[pr, landing], ...laterCommits.map((commit, i) => [pr + i + 1, commit] as [number, string])]), landedHead: () => landing,
      prMeta: n => n === pr ? ({ head: landing, files, title: id, body: `cell: ${id}` }) : ({ head: landing, files, title, body }), cells: [{ id }],
      receipt: () => ({ pr, head: landing, measuredOn: measured, servers: ['one', 'two'], tests: [], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }),
      mainReceiptGit: (args, opts) => { reads.push(JSON.stringify(args)); return immutableGit(args, opts); }, security: () => [] };
    const first = collectPrFacts([pr], deps).get(pr);
    equal('E1/incomplete proof is refused', false, first?.mainReceiptCheck?.accepted);
    equal('E1/judge does not accept an unfinished proof', false, judgeCell({ id, status: 'yellow', evidence: `PR #${pr}` }, new Map([[pr, first!]])).kind === 'sign');
    equal('U1/first round stops at the call limit', 60, reads.length);
    const firstReads = [...reads]; reads = [];
    const second = collectPrFacts([pr], deps).get(pr);
    equal('C1/next round finishes the proof', true, !!second?.mainReceiptProof);
    equal('C1/next round reads only missing answers', [], reads.filter(r => firstReads.includes(r)));
    equal('C1/replacement text is read live', 'other cell', second?.mainReceiptProof?.files[0]?.lostLines?.[0]?.replacement?.title);
    equal('E1/one round and several rounds have the same proof', reference, second?.mainReceiptProof);
    equal('U1/eleven landed files are read', 11, reference?.files.length);
    equal('U1/proof needs 113 git reads', 113, referenceCalls);
    const receipt = deps.receipt(pr, landing)!;
    equal('E1/one round and several rounds have the same verdict', mainReceiptForLanded({ receipt, pr, head: landing, cell: id, proof: reference }), second?.mainReceiptCheck);
    title = id; body = 'updated body';
    reads = []; const third = collectPrFacts([pr], deps).get(pr);
    equal('C1/completed proof needs no git reads', 0, reads.length);
    equal('C1/later pull request text is read again', [id, 'updated body'], [third?.mainReceiptProof?.files[0]?.lostLines?.[0]?.replacement?.title, third?.mainReceiptProof?.files[0]?.lostLines?.[0]?.replacement?.body]);
    equal('E1/new replacement text changes the verdict', true, third?.mainReceiptCheck?.accepted);
    const cacheFile = join(root, 'cache', 'main-receipt-reads', readdirSync(join(root, 'cache', 'main-receipt-reads'))[0] ?? 'missing');
    const stored = existsSync(cacheFile) ? JSON.parse(gunzipSync(Buffer.from(JSON.parse(readFileSync(cacheFile, 'utf8')), 'base64')).toString()) : { reads: {} };
    equal('C1/finished proof replaces compressed reads', [true, 0], [!!stored.proof, Object.keys(stored.reads).length]);
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000); if (existsSync(cacheFile)) utimesSync(cacheFile, old, old);
    reads = []; const expired = collectPrFacts([pr], deps).get(pr);
    equal('C1/old proof is read again', [60, false], [reads.length, !!expired?.mainReceiptProof]);
    const cacheFolder = join(root, 'cache', 'main-receipt-reads');
    let cacheFiles = readdirSync(cacheFolder).length;
    const changed = collectPrFacts([pr + 1], { ...deps, merged: new Map([[pr + 1, landing]]), receipt: () => ({ pr: pr + 1, head: landing, measuredOn: measured, servers: ['one', 'two'], tests: [], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }) }).get(pr + 1);
    equal('E1/another pull request cannot use the proof', false, !!changed?.mainReceiptProof);
    equal('E1/another pull request has its own store', ++cacheFiles, readdirSync(cacheFolder).length);
    for (const [part, head, land, on] of [
      ['head', 'a'.repeat(40), landing, measured],
      ['landing', landing, laterCommits[0]!, measured],
      ['measured commit', landing, landing, landing],
    ]) {
      reads = [];
      collectPrFacts([pr], { ...deps, merged: new Map([[pr, land!]]), landedHead: () => head!,
        prMeta: () => ({ head: head!, files, title: id, body: `cell: ${id}` }),
        receipt: () => ({ pr, head: head!, measuredOn: on!, servers: ['one', 'two'], tests: [], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }) });
      equal(`E1/different ${part} requires new reads`, true, reads.length > 0);
      equal(`E1/different ${part} has its own store`, ++cacheFiles, readdirSync(cacheFolder).length);
    }
    const notLanded = collectPrFacts([pr], { ...deps, cacheDir: join(root, 'not-landed'),
      receipt: () => ({ pr, head: landing, measuredOn: base, servers: ['one', 'two'], tests: [], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }) }).get(pr);
    equal('E1/landing outside measured history is refused', 'main-receipt-landing-missing', notLanded?.mainReceiptCheck?.reason);
    const signDir = join(root, 'signing'); mkdirSync(signDir);
    const signing = signingCache(signDir, () => undefined, () => {}, { epoch: () => 'scene', file: join(signDir, 'sign-cache.json'), inactiveRefreshTicks: 10 });
    let signingReads = 0;
    const signed: CollectorDeps = { ...deps, cacheDir: signDir, signingCache: signing,
      budget: { budgetMs: 1000, hardBudgetMs: 100_000, carryMaxMs: 100_000, clock: () => 0 },
      mainReceiptBudget: { clock: () => 0, deadlineMs: 60_000 },
      mainReceiptGit: (args, opts) => { signingReads++; return immutableGit(args, opts); } };
    const waiting = collectPrFacts([pr], signed).get(pr);
    equal('C1/signing cache keeps the pending reason', 'main-receipt-read-too-long', waiting?.mainReceiptCheck?.reason);
    equal('C1/signing cache retries a long read', 'active', signing.tier(pr, signed));
    signingReads = 0;
    const nextSigned = collectPrFacts([pr], { ...signed, budget: { ...signed.budget!, budgetMs: 0 } }).get(pr);
    equal('C1/a pending proof is not carried', true, signingReads > 0);
    equal('C1/signing cache publishes the finished proof', true, !!nextSigned?.mainReceiptProof);
    title = 'other cell'; body = 'changed again'; signingReads = 0;
    const refreshed = collectPrFacts([pr], { ...signed, budget: { ...signed.budget!, budgetMs: 0 } }).get(pr);
    equal('C1/signing cache refreshes replacement text', ['other cell', 'changed again'], [refreshed?.mainReceiptProof?.files[0]?.lostLines?.[0]?.replacement?.title, refreshed?.mainReceiptProof?.files[0]?.lostLines?.[0]?.replacement?.body]);
    equal('C1/signing cache refresh needs no git reads', 0, signingReads);
    title = id; body = 'updated body';
    const orderDir = join(root, 'order');
    const order: number[] = [];
    const ordered: CollectorDeps = { ...deps, cacheDir: orderDir, merged: new Map([[pr, landing], [pr + 1, landing]]),
      budget: { budgetMs: 1000, hardBudgetMs: 100_000, carryMaxMs: 100_000, clock: () => 0, onPr: ({ pr: n }) => order.push(n) },
      mainReceiptBudget: { clock: () => 0, deadlineMs: 60_000 },
      receipt: n => ({ pr: n, head: landing, measuredOn: n === pr ? measured : landing, servers: ['one', 'two'], tests: [], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }) };
    collectPrFacts([pr + 1, pr], ordered); order.length = 0;
    collectPrFacts([pr + 1, pr], ordered);
    equal('C1/pending reads are served first', pr, order[0]);
    const absentCommand = JSON.stringify(['cat-file', '-e', `${missingMeasured}:${files[0]}`]);
    let absentReads: string[] = [];
    const absentDeps: CollectorDeps = { ...deps, cacheDir: join(root, 'absent'),
      receipt: () => ({ pr, head: landing, measuredOn: missingMeasured, servers: ['one', 'two'], tests: [], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }),
      mainReceiptGit: (args, opts) => { absentReads.push(JSON.stringify(args)); return immutableGit(args, opts); } };
    collectPrFacts([pr], absentDeps);
    equal('C1/missing file is read in the first round', true, absentReads.includes(absentCommand));
    absentReads = []; collectPrFacts([pr], absentDeps);
    equal('C1/missing file answer is kept', false, absentReads.includes(absentCommand));
    let logReads = 0;
    const cutDeps: CollectorDeps = { ...deps, cacheDir: join(root, 'cut'), mainReceiptGit: (args, opts) => {
      if (args[0] === 'log' && ++logReads === 1) return { status: 0, stdout: 'cut', stderr: '' };
      return immutableGit(args, opts);
    } };
    const cut = collectPrFacts([pr], cutDeps).get(pr);
    equal('E1/cut history is refused', false, cut?.mainReceiptCheck?.accepted);
    collectPrFacts([pr], cutDeps);
    equal('C1/cut history is read again', 2, logReads);
    let laterAvailable = false, laterReads = 0;
    const delayed: CollectorDeps = { ...deps, cacheDir: join(root, 'delayed'),
      prMeta: n => n === pr ? { head: landing, files, title: id, body: `cell: ${id}` } : laterAvailable ? { head: landing, files, title: id, body: '' } : null,
      mainReceiptGit: (args, opts) => { laterReads++; return immutableGit(args, opts); } };
    collectPrFacts([pr], delayed);
    const beforeText = collectPrFacts([pr], delayed).get(pr);
    equal('E1/unavailable replacement text is refused', false, beforeText?.mainReceiptCheck?.accepted);
    laterAvailable = true; laterReads = 0;
    const afterText = collectPrFacts([pr], delayed).get(pr);
    equal('C1/new replacement text can be used later', true, afterText?.mainReceiptCheck?.accepted);
    equal('C1/new replacement text needs no git reads', 0, laterReads);
    let wholeReads = 0;
    const narrowed: CollectorDeps = { ...deps, cacheDir: join(root, 'narrowed'), mainReceiptGit: (args, opts) => {
      if (args[0] === 'log' && !args.includes('--')) { wholeReads++; return { status: null, stdout: 'partial', stderr: '', timedOut: true }; }
      return immutableGit(args, opts);
    } };
    let narrowResult = collectPrFacts([pr], narrowed).get(pr);
    for (let round = 0; round < 5 && !narrowResult?.mainReceiptProof; round++) narrowResult = collectPrFacts([pr], narrowed).get(pr);
    equal('C1/whole history timeout is remembered', 1, wholeReads);
    equal('C1/narrowed history finishes', true, !!narrowResult?.mainReceiptProof);
    let now = 0, slowReads = 0;
    const slow: CollectorDeps = { ...deps, cacheDir: join(root, 'slow'),
      mainReceiptBudget: { clock: () => now, deadlineMs: 1_000_000 },
      mainReceiptGit: (args, opts) => { slowReads++; now += 1000; return immutableGit(args, opts); } };
    let timed = collectPrFacts([pr], slow).get(pr);
    equal('C1/time limit refuses unfinished proof', 'main-receipt-read-too-long', timed?.mainReceiptCheck?.reason);
    equal('C1/time limit counts only reads that ran', 20, slowReads);
    for (let round = 0; round < 10 && !timed?.mainReceiptProof; round++) timed = collectPrFacts([pr], slow).get(pr);
    equal('C1/time limited rounds finish', true, !!timed?.mainReceiptProof);
    const stalled: CollectorDeps = { ...deps, cacheDir: join(root, 'stalled'), mainReceiptBudget: { clock: () => now, deadlineMs: 1_000_000 },
      mainReceiptGit: () => { now += 20_000; return { status: null, stdout: '', stderr: 'timeout', timedOut: true }; } };
    const stuck = collectPrFacts([pr], stalled);
    const stuckCheck = stuck.get(pr)?.mainReceiptCheck;
    equal('C1/stalled read names its command', true, stuckCheck?.accepted === false && (stuckCheck.detail?.includes('git merge-base') ?? false));
    equal('C1/judge shows the stalled command', true, judgeCell({ id, status: 'yellow', evidence: `PR #${pr}` }, stuck).why.includes('git merge-base'));
    let retried = 0;
    collectPrFacts([pr], { ...stalled, mainReceiptGit: (args, opts) => { retried++; return immutableGit(args, opts); } });
    equal('C1/a timed out read is tried again', true, retried > 0);
    run('switch', '-qc', 'metadata-error', base);
    mkdirSync(join(repo, 'src'), { recursive: true });
    const testPath = 'src/check.test.ts';
    writeFileSync(join(repo, testPath), "test('check', () => { expect(1).toBe(1); });\n");
    const testLanding = commit('test landing');
    writeFileSync(join(repo, testPath), "test('check', () => { expect(1).toBe(1); });\n// comment\n");
    const testMeasured = commit('test later');
    const metadataError: CollectorDeps = { ...deps, cacheDir: join(root, 'metadata-error'),
      merged: new Map([[pr, testLanding], [pr + 1, testMeasured]]), landedHead: () => testLanding,
      prMeta: n => { if (n !== pr) throw new Error('metadata unavailable'); return { head: testLanding, files: [testPath], title: id, body: '' }; },
      receipt: () => ({ pr, head: testLanding, measuredOn: testMeasured, servers: ['one', 'two'], tests: [testPath], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }) };
    const metadataFailure = collectPrFacts([pr], metadataError).get(pr);
    equal('E1/metadata read failure is refused', false, metadataFailure?.mainReceiptCheck?.accepted);
    const metadataFailureAgain = collectPrFacts([pr], metadataError).get(pr);
    equal('E1/cached proof still refuses metadata read failure', false, metadataFailureAgain?.mainReceiptCheck?.accepted);
    ctx.recorder.event('judge.main-receipt-reading-goes-on', { referenceCalls, failures });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  } finally {
    if (originalRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = originalRoot;
    rmSync(root, { recursive: true, force: true });
  }
} }];
