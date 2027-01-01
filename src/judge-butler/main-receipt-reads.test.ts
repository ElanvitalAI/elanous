import { resetOpsValuesMemo, setOpsValue } from '../kit/ops-values/live.js';
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { GitRun } from '../git-fs/smart-run.js';
import { collectPrFacts } from './collector.js';
import { readMainReceiptProof } from '../land-graph/main-receipt-proof.js';
import { mainReceiptStore } from '../land-graph/main-receipt-store.js';
import { judgeCell } from './done-when.js';

function fixture(files: number, check: (git: GitRun, landing: string, measured: string, root: string) => void, source?: string) {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'main-receipt-reads-'));
  const git: GitRun = (args, opts) => {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: opts?.timeoutMs ?? 10_000 });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
  };
  const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  try {
    run('init', '-q'); run('config', 'user.name', 'scene'); run('config', 'user.email', 'scene@example.invalid');
    run('commit', '--allow-empty', '-qm', 'base'); mkdirSync(join(root, 'src'));
    for (let i = 0; i < files; i++) writeFileSync(join(root, `src/part-${i}.ts`), source ?? `export const part${i} = ${i};\n`);
    run('add', '.'); run('commit', '-qm', 'landing'); const landing = run('rev-parse', 'HEAD');
    writeFileSync(join(root, 'unrelated'), 'later\n'); run('add', '.'); run('commit', '-qm', 'later');
    run('commit', '--allow-empty', '-qm', 'an unrelated empty commit');
    check(git, landing, run('rev-parse', 'HEAD'), root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('one PR has a 200-call ceiling and returns null with an explicit reason', () => {
  fixture(55, (git, landing, measured) => {
    let calls = 0, why = '';
    const proof = readMainReceiptProof((args, opts) => { calls++; return git(args, opts); }, 1527, landing, landing, measured,
      () => undefined, { onFailure: reason => { why = reason; } });
    expect(proof).toBeNull(); expect(calls).toBe(200); expect(why).toBe('main-receipt-read-too-long');
    const cell = 'MAIN-RECEIPT-BOUNDED-READS';
    const facts = collectPrFacts([1527], { merged: new Map([[1527, landing]]), landedHead: () => landing,
      mainReceiptGit: git, prMeta: () => ({ head: landing, files: ['src/part-0.ts'], title: cell, body: `칸: ${cell}` }),
      cells: [{ id: cell }], receipt: () => ({ pr: 1527, head: landing, measuredOn: measured, servers: ['a', 'b'], tests: [], scenes: [],
        dir: '/tmp/receipt', focusedFiles: 0, focused: { exit: 0 } }), security: () => [], securityPostLand: () => true });
    expect(facts.get(1527)?.mainReceiptProof).toBeNull();
    const verdict = judgeCell({ id: cell, status: 'yellow', evidence: 'PR #1527' }, facts);
    expect(verdict.kind).toBe('missing'); expect(verdict.why).toContain('main-receipt-read-too-long');
  });
}, 180_000); // Two independent reader budgets plus real-git fixture setup.


test('the remaining 90-second budget bounds the git subprocess and late results are refused', () => {
  fixture(1, (git, landing, measured) => {
    let now = 0, why = '', cmd: string | undefined, timeout: number | undefined;
    const proof = readMainReceiptProof((args, opts) => {
      timeout = opts?.timeoutMs; const result = git(args, opts); now = 90_001; return result;
    }, 1527, landing, landing, measured, () => undefined, { clock: () => now, onFailure: (reason, command) => { why = reason; cmd = command; } });
    expect(timeout).toBe(90_000); expect(proof).toBeNull(); expect(why).toBe('main-receipt-read-too-long');
    expect(cmd).toBe(`git merge-base --is-ancestor ${landing} ${measured}`);
  });
});

test('a slow git command at a later position is named, while many short commands name none', () => {
  fixture(6, (git, landing, measured) => {
    let secondNow = 0, secondWhy = '', secondCmd: string | undefined, secondCalls = 0;
    const secondProof = readMainReceiptProof((args, opts) => {
      secondCalls++;
      if (secondCalls === 1) { secondNow += 5; return git(args, opts); }
      secondNow += 90_000;
      return { status: null, stdout: '', stderr: 'timeout', timedOut: true };
    }, 1527, landing, landing, measured, () => undefined, {
      clock: () => secondNow,
      onFailure: (reason, command) => { secondWhy = reason; secondCmd = command; },
    });
    expect(secondProof).toBeNull();
    expect(secondWhy).toBe('main-receipt-read-too-long');
    expect(secondCmd).toBe(`git diff --name-status -z -M ${landing}^1 ${landing}`);

    let manyNow = 0, manyWhy = '', manyCmd: string | undefined;
    const manyProof = readMainReceiptProof((args, opts) => {
      manyNow += 10_000;
      return git(args, opts);
    }, 1527, landing, landing, measured, () => undefined, {
      clock: () => manyNow,
      onFailure: (reason, command) => { manyWhy = reason; manyCmd = command; },
    });
    expect(manyProof).toBeNull();
    expect(manyWhy).toBe('main-receipt-read-too-long');
    expect(manyCmd).toBeUndefined();
  });
});

test('failed, timed out and cut history reads never become an accepted proof', () => {
  fixture(1, (git, landing, measured) => {
    expect(readMainReceiptProof(git, 1527, landing, landing, measured, () => undefined)?.files).toHaveLength(1);
    for (const damage of ['failed', 'timeout', 'cut', 'range'] as const) {
      const broken: GitRun = (args, opts) => {
        const r = git(args, opts);
        if (args[0] !== 'log') return r;
        if (damage === 'failed') return { ...r, status: 128 };
        if (damage === 'timeout') return { ...r, timedOut: true };
        return { ...r, stdout: damage === 'range' ? '' : r.stdout.slice(0, -1) };
      };
      expect(readMainReceiptProof(broken, 1527, landing, landing, measured, () => undefined)).toBeNull();
    }
  });
});


test('comments, multiline imports and bracket lines are ignored without extra history reads', () => {
  const source = "import {\n  first,\n  second\n} from 'external';\n/*\nPlain comment text is not a product line.\n*/\nexport const kept = 1;\n;\n";
  fixture(1, (git, landing, _measured, root) => {
    writeFileSync(join(root, 'src/part-0.ts'), 'export const kept = 1;\n');
    expect(git(['add', '.']).status).toBe(0); expect(git(['commit', '-qm', 'OTHER-CELL']).status).toBe(0);
    const measured = git(['rev-parse', 'HEAD']).stdout.trim(), reads: string[][] = [];
    const proof = readMainReceiptProof((args, opts) => {
      reads.push([...args]); expect(opts?.timeoutMs).toBeGreaterThan(0); expect(opts?.timeoutMs).toBeLessThanOrEqual(90_000);
      return git(args, opts);
    }, 1527, landing, landing, measured, () => undefined);
    expect(proof?.files[0]?.lostLines).toEqual([]);
    expect(proof?.files[0]?.retainedLines).toBe(1);
    expect(reads.filter(args => args[0] === 'log')).toHaveLength(1);
    expect(reads.length).toBeLessThanOrEqual(200);
  }, source);
});

test('missing and invalid receipt limits make the proof unreadable before git runs', () => {
  fixture(1, (git, landing, measured, root) => {
    const oldRoot = process.env.ELANOUS_RUNTIME_ROOT;
    const dir = join(root, 'policy-root', 'graphs', 'policies'); mkdirSync(dir, { recursive: true });
    try {
      process.env.ELANOUS_RUNTIME_ROOT = join(root, 'policy-root');
      for (const policy of [
        'main_receipt: { calls: 200, whole_log_sec: 25 }',
        'main_receipt: { read_sec: 0, calls: 200, whole_log_sec: 25 }',
        'main_receipt: { read_sec: 90, calls: 200.5, whole_log_sec: 25 }',
        'main_receipt: { read_sec: 90, calls: 200, whole_log_sec: 3601 }',
      ]) {
        writeFileSync(join(dir, 'judging.yaml'), policy);
        let calls = 0;
        expect(readMainReceiptProof((args, opts) => { calls++; return git(args, opts); }, 1527, landing, landing, measured, () => undefined)).toBeNull();
        expect(calls).toBe(0);
      }
    } finally {
      if (oldRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = oldRoot;
    }
  });
});

test('a live ops value changes the reader timeout', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'receipt-ops-'));
  const oldState = process.env.ELANOUS_STATE_DIR;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    resetOpsValuesMemo();
    const result = await setOpsValue({ key: 'judging.yaml#main_receipt.read_sec', value: 12, by: 'OP', why: 'test reader' }, { stateRoot: root });
    expect(result.ok).toBe(true);
    let timeout = 0;
    const sha = 'a'.repeat(40);
    const proof = readMainReceiptProof((_args, opts) => { timeout = opts?.timeoutMs ?? 0; return { status: 1, stdout: '', stderr: '' }; }, 1, sha, sha, sha, () => undefined);
    expect(proof?.ancestor).toBe(false);
    expect(timeout).toBe(12_000);
  } finally {
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    resetOpsValuesMemo(); rmSync(root, { recursive: true, force: true });
  }
});

test('a long test file is read once per commit, not once per test name, and the short git form says the same as the long one', () => {
  fixture(1, (git, _landing, _measured, root) => {
    const file = join(root, 'src/long.test.ts'), names = 400;
    const body = (one: number, two: number) => Array.from({ length: names }, (_, i) => `test('name ${i}', () => {\n  // a note of case ${i}\n  expect(f(${i})).toBe(${i % 50 === 0 ? i + one : i % 50 === 1 ? i + two : i});\n});\n`).join('');
    const save = (one: number, two: number, title: string) => { writeFileSync(file, body(one, two)); expect(git(['add', '.']).status).toBe(0); expect(git(['commit', '-qm', title]).status).toBe(0); return git(['rev-parse', 'HEAD']).stdout.trim(); };
    const landing = save(0, 0, 'landing'), changed = save(1, 0, 'OTHER-CELL (#9)'), measured = save(1, 1, 'OTHER-CELL (#10)');
    const forms = new Set<string>(), split = String.prototype.split;
    const long = body(0, 0).length / 2;
    let longSplits = 0, longAnswers = 0;
    const proofBy = (run: GitRun) => readMainReceiptProof(run, 1527, landing, landing, measured, () => ({ title: 'OTHER-CELL', body: 'x' }));
    let proof: ReturnType<typeof proofBy>;
    String.prototype.split = function (this: string, ...a: unknown[]) { if (this.length > long) longSplits++; return Reflect.apply(split, this, a) as string[]; } as typeof split;
    try { proof = proofBy((args, opts) => { if (args[0] === 'blame') forms.add(args[2]!); const r = git(args, opts); if (r.stdout.length > long) longAnswers++; return r; }); } finally { String.prototype.split = split; }
    expect([...forms]).toEqual(['--porcelain']);
    const row = proof!.files.find(f => f.path === 'src/long.test.ts')!;
    expect(row.lostAssertions).toHaveLength(names / 25);
    expect(new Set(row.lostAssertions.map(a => a.replacement?.commit))).toEqual(new Set([changed, measured]));
    expect(longSplits).toBe(longAnswers); // each answer of git once: before, the text above each of the later half of the names as well
    expect(proofBy((args, opts) => git(args[0] === 'blame' ? args.map(a => a === '--porcelain' ? '--line-porcelain' : a) : args, opts))).toEqual(proof!);
  });
}, 60_000);

test('long answers of git are kept packed, come back as they were, and answers in the old form are dropped', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'main-receipt-store-'));
  try {
    const identity = [1527, 'a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)] as const;
    const long = { status: 0, stdout: 'a line with 한글\n'.repeat(2000), stderr: '' }, short = { status: 0, stdout: 'short', stderr: '' };
    const first = mainReceiptStore(dir, identity);
    first.saveRead(['blame', '--porcelain', 'x'], long, false); first.saveRead(['diff', 'x'], short, false);
    first.saveRead(['blame', '--line-porcelain', 'x'], long, false);
    expect(first.cachedRead(['blame', '--porcelain', 'x'])).toEqual(long);
    first.finish(null);
    const file = join(dir, 'main-receipt-reads', readdirSync(join(dir, 'main-receipt-reads'))[0]!);
    expect(gunzipSync(Buffer.from(JSON.parse(readFileSync(file, 'utf8')) as string, 'base64')).toString()).not.toContain('a line with');
    const next = mainReceiptStore(dir, identity);
    expect(next.cachedRead(['blame', '--porcelain', 'x'])).toEqual(long);
    expect(next.cachedRead(['diff', 'x'])).toEqual(short);
    expect(next.cachedRead(['blame', '--line-porcelain', 'x'])).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
