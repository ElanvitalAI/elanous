import { resetOpsValuesMemo, setOpsValue } from '../kit/ops-values/live.js';
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitRun } from '../git-fs/smart-run.js';
import { collectPrFacts } from './collector.js';
import { readMainReceiptProof } from '../land-graph/main-receipt-proof.js';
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
    let now = 0, why = '', timeout: number | undefined;
    const proof = readMainReceiptProof((args, opts) => {
      timeout = opts?.timeoutMs; const result = git(args, opts); now = 90_001; return result;
    }, 1527, landing, landing, measured, () => undefined, { clock: () => now, onFailure: reason => { why = reason; } });
    expect(timeout).toBe(90_000); expect(proof).toBeNull(); expect(why).toBe('main-receipt-read-too-long');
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
