import { createHash } from 'node:crypto';
import { describe, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { debug } from '../debug/log.js';
import { resolveOverlapEvidencePath, verifyAllSameHeadReviews, verifyAncestorAutoPass, verifyOverlapEvidence, verifyOverlapEvidenceVirtualRebase } from './pr-land-overlap-evidence.js';
import { runPrLand } from './pr-cli.js';
import { loadTypefixCarryContext, proveTypefixCarry, type ProveTypefixCarryInput, type TypefixCarryDeps, type TypefixCarryReceipt } from './review-typefix-carry.js';
import { computeReceiptKey, GATE_RECEIPT_SCHEMA, type GateReceipt } from '../self-implement/gate-receipt-registry.js';
import type { CmdRunner } from '../autopilot/pr-manager.js';

const HEAD = '0123456789abcdef0123456789abcdef01234567';
const PR = 26343;
const review = (headCommit: string, pr = PR) => JSON.stringify({ pr, headCommit, reviewed: true, verdict: 'pass', mustFix: [] });

function check(filenameHead: string, contentHead: string, filenamePr = PR, contentPr = PR) {
  const path = `/state/review-results/card-${filenamePr}-${filenameHead}.json`;
  const run: CmdRunner = () => ({ ok: true, out: '', err: '' });
  return verifyOverlapEvidence({
    evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo', run,
    reviewResultsDir: '/state/review-results',
    listDir: () => [`card-${filenamePr}-${filenameHead}.json`], reviewMtime: () => 1, reviewRealPath: (path) => path,
    readFile: (file) => file === '/evidence.json'
      ? JSON.stringify({ pr: PR, head: HEAD, reviewResult: path })
      : review(contentHead, contentPr),
    overlappingLandings: ['abcdef1234567'],
  });
}

const BASE_TIP = 'fedcba9876543210fedcba9876543210fedcba98';
const GATE_BASE = 'aaaabbbbccccddddaaaabbbbccccddddaaaabbbb';
const FORK = '1111222233334444111122223333444411112222';
const WINDOW_COMMIT = '9999888877776666999988887777666699998888';
const STD_DIR = '/state/review-results';
const COMMIT_MARK = '\u0001';

describe('CLI overlap evidence path', () => {
  test('runPrLand generates and verifies the carry from measured repair evidence', async () => {
    const observed: Array<{ category: string; event: string; data?: unknown }> = [];
    const log = spyOn(debug, 'log').mockImplementation((category, event, data) => { observed.push({ category, event, data }); });
    const root = mkdtempSync(join(tmpdir(), 'typefix-carry-production-'));
    const cwd = join(root, 'repo'); const bare = join(root, 'remote.git'); const reviewResultsDir = join(root, '.elanous', 'review-results');
    mkdirSync(cwd, { recursive: true }); mkdirSync(reviewResultsDir, { recursive: true });
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    try {
      spawnSync('git', ['init', '--bare', bare], { cwd: root, encoding: 'utf8' });
      git('init', '-b', 'main'); git('config', 'user.name', 'Typefix Carry Test'); git('config', 'user.email', 'typefix-carry@example.test');
      git('remote', 'add', 'origin', bare);
      writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext' } }));
      mkdirSync(join(cwd, 'src'), { recursive: true });
      writeFileSync(join(cwd, 'src/value.ts'), 'export const answer = 0;\n');
      git('add', '.'); git('commit', '-m', 'Merge pull request #26342 from fixture/overlap');
      const base = git('rev-parse', 'HEAD'); git('push', 'origin', 'main');
      git('fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main');
      git('checkout', '-b', 'reviewed-pr');
      writeFileSync(join(cwd, 'src/value.ts'), 'export const answer = 42;\nexport const retained = true;\n');
      git('add', 'src/value.ts'); git('commit', '-m', 'PR source');
      const fromHead = git('rev-parse', 'HEAD');
      const priorPath = join(reviewResultsDir, `card-${PR}-${fromHead.slice(0, 12)}.json`);
      const priorText = JSON.stringify({ pr: PR, headCommit: fromHead, reviewed: true, verdict: 'pass', mustFix: [] });
      writeFileSync(priorPath, priorText);
      writeFileSync(join(cwd, 'src/value.ts'), 'export const answer: number = 42;\nexport const retained = true;\n');
      git('add', 'src/value.ts'); git('commit', '-m', 'type annotation repair');
      const newHead = git('rev-parse', 'HEAD');
      const gateIdentity = { headCommit: newHead, baseCommit: base, bunVersion: 'bun-test', lockfileHash: 'absent',
        radiusFiles: ['src/value.ts'], checks: [`typecheck@${base}`, 'changed-tests'], envFingerprint: 'a'.repeat(64) };
      const gate: GateReceipt = { ...gateIdentity, schema: GATE_RECEIPT_SCHEMA, key: computeReceiptKey(gateIdentity, 'passed'), verdict: 'passed', savedAt: new Date(0).toISOString() };
      const receiptPath = join(reviewResultsDir, `typefix-carry-${PR}-${newHead.slice(0, 12)}.json`);
      const sources = {
        readEvents: () => [
          { category: 'pr.land', event: 'drift-classified', data: { pr: PR, head: fromHead, verdict: 'drift' } },
          { category: 'pr.land', event: 'drift-repair-launched', data: { pr: PR, runId: 'repair-run-test', fromHead } },
          { category: 'pr.land', event: 'drift-repair-landed', data: { pr: PR, runId: 'repair-run-test', fromHead, newHead, baseSha: base } },
        ],
        readGateReceipts: () => ({ [gate.key]: gate }),
      };
      writeFileSync(join(cwd, '.git', 'evidence.json'), JSON.stringify({ pr: PR, head: newHead, reviewResult: receiptPath }));
      const evidencePath = join(cwd, '.git', 'evidence.json');
      const url = `https://github.com/example/repo/pull/${PR}`;
      const run: CmdRunner = (cmd, args, opts) => {
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') {
          const value = args.includes('--jq') ? 'CONFLICTING' : JSON.stringify({ headRefOid: newHead, headRefName: 'reviewed-pr',
            baseRefName: 'main', state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', url });
          return { ok: true, out: value, err: '' };
        }
        if (cmd === 'gh') return { ok: false, out: '', err: 'external GitHub mutation stubbed in test' };
        if (cmd === 'git' && args.join(' ') === 'config --get remote.origin.url') return { ok: true, out: 'https://github.com/example/repo.git', err: '' };
        if (cmd === 'git' && args[0] === 'ls-remote') return { ok: true, out: `${base}\trefs/heads/main\n`, err: '' };
        const result = spawnSync(cmd, [...args], { cwd: opts?.cwd ?? cwd, encoding: 'utf8' });
        return { ok: result.status === 0, out: result.stdout ?? '', err: result.stderr ?? '' };
      };
      const dryRunVerdict = verifyOverlapEvidence({
        evidencePath, pr: PR, expectedHead: newHead, remote: 'origin', branch: 'main', cwd, run,
        readFile: (path) => path === evidencePath ? readFileSync(path, 'utf8')
          : path === priorPath ? readFileSync(path, 'utf8') : (() => { throw new Error('virtual carry receipt must not be read from disk'); })(),
        reviewResultsDir, listDir: (dir) => readdirSync(dir), reviewMtime: (path) => statSync(path).mtimeMs,
        reviewRealPath: (path) => realpathSync(path), overlappingLandings: [base],
        persistTypefixCarryReceipt: false, typefixCarryEvidenceSources: sources,
      });
      if (!dryRunVerdict.ok || (dryRunVerdict.ok && dryRunVerdict.mode !== 'already-ancestor') || existsSync(receiptPath)) {
        console.error(`[typefix-carry-test] dry-run mismatch; verdict=${JSON.stringify(dryRunVerdict)} receiptExists=${existsSync(receiptPath)}`);
      }
      expect(dryRunVerdict).toMatchObject({ ok: true, mode: 'already-ancestor' });
      expect(existsSync(receiptPath)).toBe(false);
      const competingReviewPath = join(reviewResultsDir, `card-${PR}-${newHead.slice(0, 12)}.json`);
      writeFileSync(competingReviewPath, review(newHead));
      const rejectedCarry = verifyOverlapEvidence({
        evidencePath, pr: PR, expectedHead: newHead, remote: 'origin', branch: 'main', cwd, run,
        readFile: (path) => path === evidencePath || path === priorPath || path === competingReviewPath
          ? readFileSync(path, 'utf8') : (() => { throw new Error(`unexpected read: ${path}`); })(),
        reviewResultsDir, listDir: (dir) => readdirSync(dir), reviewMtime: (path) => statSync(path).mtimeMs,
        reviewRealPath: (path) => realpathSync(path), overlappingLandings: [base],
        persistTypefixCarryReceipt: true, typefixCarryEvidenceSources: sources,
      });
      expect(rejectedCarry).toMatchObject({ ok: false, reason: 'carry-new-head-review-exists' });
      expect(existsSync(receiptPath)).toBe(false);
      rmSync(competingReviewPath);
      const manager = {
        findPrForBranch: () => url, findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url }),
        upsertPr: () => ({ ok: true, url, reused: true }), closePr: () => true, mergePr: () => false,
        mergePrOutcome: () => ({ ok: false, kind: 'not-merged', state: 'OPEN' }),
      };
      const preflightDiagnostics: string[] = [];
      preflightDiagnostics.push(`head=${git('rev-parse', 'HEAD')} status=${JSON.stringify(git('status', '--porcelain'))}`);
      preflightDiagnostics.push(`pr=${run('gh', ['pr', 'view', String(PR), '--json', 'headRefOid,headRefName,baseRefName,state,isDraft,url'], { cwd }).out}`);
      const messages: string[] = [];
      const runWithEvidence = async (readGateReceipts: typeof sources.readGateReceipts) => runPrLand({
        pr: String(PR), expectedHead: newHead, overlapEvidence: '.git/evidence.json', cwd,
      }, {
        manager: manager as never, run, resolveBase: () => 'origin/main', currentBranch: () => 'reviewed-pr',
        reviewResultsDir, listOpenPrs: () => [], decideOverlapLanding: () => ({ outcome: 'unavailable', channel: 'all-failed', interactive: false }),
        typefixCarryEvidenceSources: { ...sources, readGateReceipts },
        runTypecheckGate: () => true, runIsolationGate: () => true, runMockModuleRestoreGate: () => true,
        runModelHardcodeGate: () => true, runDaemonPortGate: () => true, runTestInterferenceGate: async () => 0,
        runLandGlobalChecks: () => true, runAndroidGate: () => true, runIosGate: () => true, runPwaGate: () => true,
        runPublicLeakGate: () => 0, runExportLeakCheck: () => ({ measured: true, hits: [] }),
        runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }), prodFreezeRoot: join(root, 'freeze'),
        out: { log: (line) => messages.push(line), error: (line) => messages.push(line) },
      });
      const code = await runWithEvidence(sources.readGateReceipts);
      if (code === 0) console.error(`[typefix-carry-test] unexpected zero exit; messages=${JSON.stringify(messages)} events=${JSON.stringify(observed)}`);
      expect(code).not.toBe(0); // The mocked merge boundary refuses after overlap evidence has been accepted.
      if (!observed.some((row) => row.category === 'pr.land' && row.event === 'typefix-carry-accepted')) {
        const diagnostic = `carry acceptance event missing; preflight=${JSON.stringify(preflightDiagnostics)} messages=${JSON.stringify(messages)} events=${JSON.stringify(observed)}`;
        console.error(`[typefix-carry-test] ${diagnostic}`);
        throw new Error(diagnostic);
      }
      expect(observed.some((row) => row.category === 'pr.land' && row.event === 'typefix-carry-accepted')).toBe(true);
      if (!observed.some((row) => row.category === 'pr.land' && row.event === 'overlap-evidence'
        && row.data !== null && typeof row.data === 'object' && 'reason' in row.data && row.data.reason === 'already-ancestor')) {
        const diagnostic = `already-ancestor event missing; messages=${JSON.stringify(messages)} events=${JSON.stringify(observed)}`;
        console.error(`[typefix-carry-test] ${diagnostic}`);
        throw new Error(diagnostic);
      }
      const generated = JSON.parse(readFileSync(receiptPath, 'utf8')) as TypefixCarryReceipt;
      if (generated.reviewer !== 'typefix-carry' || generated.carry?.fromHead !== fromHead
        || generated.carry?.repairRunId !== 'repair-run-test' || generated.carry?.gateReceipt?.headCommit !== newHead
        || generated.carry?.gateReceipt?.baseCommit !== base
        || JSON.stringify(generated.carry?.delta) !== JSON.stringify({ files: ['src/value.ts'], added: 1, removed: 1 })) {
        console.error(`[typefix-carry-test] generated receipt mismatch; receipt=${JSON.stringify(generated)}`);
      }
      expect(generated.reviewer).toBe('typefix-carry');
      expect(generated.carry).toMatchObject({ fromHead, repairRunId: 'repair-run-test', gateReceipt: { headCommit: newHead, baseCommit: base } });
      expect(generated.carry.delta).toEqual({ files: ['src/value.ts'], added: 1, removed: 1 });

      const tsconfigPath = join(cwd, 'tsconfig.json');
      const ordinaryTsconfig = readFileSync(tsconfigPath, 'utf8');
      writeFileSync(tsconfigPath, JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', emitDecoratorMetadata: true } }));
      try {
        const metadataContext = loadTypefixCarryContext(generated, receiptPath, {
          cwd, remote: 'origin', branch: 'main', reviewResultsDir,
          readEvents: sources.readEvents, readGateReceipts: sources.readGateReceipts,
        });
        expect(metadataContext).not.toBeNull();
        expect(metadataContext?.deps.transpile('class Example {}', 'src/value.ts')).toBeNull();

        const unrelatedBase = 'a'.repeat(40);
        const unrelatedIdentity = { ...gateIdentity, baseCommit: unrelatedBase, checks: [`typecheck@${unrelatedBase}`, 'changed-tests'] };
        const unrelatedGate: GateReceipt = { ...unrelatedIdentity, schema: GATE_RECEIPT_SCHEMA,
          key: computeReceiptKey(unrelatedIdentity, 'passed'), verdict: 'passed', savedAt: new Date(0).toISOString() };
        const unrelatedReceipt: TypefixCarryReceipt = { ...generated,
          carry: { ...generated.carry, gateReceipt: { headCommit: newHead, baseCommit: unrelatedBase, key: unrelatedGate.key } } };
        const unrelatedEvents = sources.readEvents().map((row) => row.event === 'drift-repair-landed'
          ? { ...row, data: { ...(row.data as Record<string, unknown>), baseSha: unrelatedBase } } : row);
        expect(loadTypefixCarryContext(unrelatedReceipt, receiptPath, {
          cwd, remote: 'origin', branch: 'main', reviewResultsDir,
          readEvents: () => unrelatedEvents, readGateReceipts: () => ({ [unrelatedGate.key]: unrelatedGate }),
        })).toBeNull();
      } finally { writeFileSync(tsconfigPath, ordinaryTsconfig); }

      writeFileSync(receiptPath, `${JSON.stringify({ ...generated, staleMarker: true }, null, 2)}\n`);
      const staleReceiptDryRun = verifyOverlapEvidence({
        evidencePath, pr: PR, expectedHead: newHead, remote: 'origin', branch: 'main', cwd, run,
        readFile: (path) => path === evidencePath || path === priorPath || path === receiptPath
          ? readFileSync(path, 'utf8') : (() => { throw new Error(`unexpected read: ${path}`); })(),
        reviewResultsDir, listDir: (dir) => readdirSync(dir), reviewMtime: (path) => statSync(path).mtimeMs,
        reviewRealPath: (path) => realpathSync(path), overlappingLandings: [base],
        persistTypefixCarryReceipt: false, typefixCarryEvidenceSources: sources,
      });
      expect(staleReceiptDryRun).toMatchObject({ ok: true, mode: 'already-ancestor' });
      expect(readFileSync(receiptPath, 'utf8')).toContain('"staleMarker": true');

      rmSync(receiptPath);
      messages.length = 0;
      const rejected = await runWithEvidence(() => ({}));
      if (rejected !== 1 || !messages.some((line) => line.includes('carry-unmeasured'))) {
        console.error(`[typefix-carry-test] rejection mismatch; code=${rejected} messages=${JSON.stringify(messages)}`);
      }
      expect(rejected).toBe(1);
      expect(messages.some((line) => line.includes('carry-unmeasured'))).toBe(true);
      expect(() => readFileSync(receiptPath, 'utf8')).toThrow();
    } finally { log.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  }, 180_000); // 출처: #46373 pregate light msb1 — 57.3 s (693bbeaf) · 84.8 s (84801986) under load (real git repo ⊕ bare remote ⊕ runPrLand · no train port in this test); local 52.7 s at load 44–59 — the 5 s default flaked

  test('re-proves a typefix-carry receipt before accepting it as the selected review', () => {
    const fromHead = '1'.repeat(40);
    const base = '3'.repeat(40);
    const source = 'export const answer: number = 42;';
    const priorReview = JSON.stringify({ pr: PR, headCommit: fromHead, reviewed: true, verdict: 'pass', mustFix: [] });
    const carryInput: ProveTypefixCarryInput = {
      pr: PR, fromHead, newHead: HEAD, fromReview: `/state/review-results/card-${PR}-${fromHead.slice(0, 12)}.json`,
      fromReviewSha256: createHash('sha256').update(priorReview).digest('hex'), fromReviewVerdict: 'pass', fromReviewMustFix: [],
      driftReceipt: { pr: PR, head: fromHead, verdict: 'drift' },
      repairRun: { runId: 'repair-run', fromHead, newHead: HEAD, baseSha: base },
    };
    const carryDeps: TypefixCarryDeps = {
      readReview: () => priorReview, validatePriorVerdict: () => true,
      measure: () => ({
        commits: [{ sha: HEAD, parents: [fromHead], kind: 'repair' }], mergeCommit: null,
        mergeParent2IsOriginMainAncestor: null, repairCommit: HEAD,
        delta: [{ path: 'src/value.ts', status: 'modified', binary: false, added: 1, removed: 1, assertionChanged: false }],
        originalPrFiles: ['src/value.ts'], virtualSources: { 'src/value.ts': source }, newSources: { 'src/value.ts': source },
        gateReceipt: { headCommit: HEAD, baseCommit: base, key: 'gate-key', typecheck: 'PASS', prTests: 'PASS' }, requiredBase: base,
      }),
      transpile: () => 'export const answer = 42;',
    };
    const proof = proveTypefixCarry(carryInput, carryDeps);
    expect(proof.ok).toBe(true);
    if (!proof.ok) return;
    const name = `typefix-carry-${PR}-${HEAD.slice(0, 12)}.json`;
    const path = `${STD_DIR}/${name}`;
    const receiptText = JSON.stringify(proof.receipt);
    const reviewName = `card-${PR}-${HEAD.slice(0, 12)}.json`;
    const evidenceInput = {
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
      run: () => ({ ok: true, out: '', err: '' }), reviewResultsDir: STD_DIR, listDir: () => [name],
      reviewMtime: () => 1, reviewRealPath: (value: string) => value, overlappingLandings: ['abcdef1234567'],
      loadTypefixCarryContext: () => ({ input: carryInput, deps: carryDeps }),
      readFile: (file: string) => file === '/evidence.json' ? JSON.stringify({ pr: PR, head: HEAD, reviewResult: path })
        : file === `${STD_DIR}/${reviewName}` ? review(HEAD) : receiptText,
    };
    const result = verifyOverlapEvidence(evidenceInput);
    expect(result).toEqual({ ok: true, mode: 'already-ancestor', reviewResult: path });
    const removedReviewer = { ...proof.receipt };
    delete (removedReviewer as { reviewer?: string }).reviewer;
    for (const tampered of [
      JSON.stringify(removedReviewer),
      JSON.stringify({ ...proof.receipt, reviewer: 'ordinary-review' }),
    ]) {
      const rejected = verifyOverlapEvidence({
        ...evidenceInput,
        readFile: (file: string) => file === '/evidence.json' ? JSON.stringify({ pr: PR, head: HEAD, reviewResult: path }) : tampered,
      });
      expect(rejected).toEqual({ ok: false, reason: 'carry-unmeasured' });
    }
    const currentHeadReviewWins = verifyOverlapEvidence({
      ...evidenceInput, listDir: () => [name, reviewName],
    });
    expect(currentHeadReviewWins).toEqual({ ok: false, reason: 'carry-new-head-review-exists' });
    const unmeasured = verifyOverlapEvidence({ ...evidenceInput, loadTypefixCarryContext: undefined });
    expect(unmeasured).toEqual({ ok: false, reason: 'carry-unmeasured' });
  });

  test('resolves a relative --overlap-evidence path under the selected repository cwd', () => {
    expect(resolveOverlapEvidencePath('.state/overlap.json', '/work/target')).toBe('/work/target/.state/overlap.json');
    expect(resolveOverlapEvidencePath('/absolute/evidence.json', '/work/target')).toBe('/absolute/evidence.json');
  });

  test('pinned pr land dry-run reads relative evidence from --cwd and proves overlap with real git', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'pr-land-overlap-cli-'));
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    const messages: string[] = [];
    try {
      git('init', '-b', 'main');
      git('config', 'user.name', 'Overlap CLI Test');
      git('config', 'user.email', 'overlap-cli@example.test');
      git('remote', 'add', 'origin', 'https://github.com/example/repo.git');
      writeFileSync(join(cwd, '.gitignore'), '.state/\n');
      writeFileSync(join(cwd, 'file.txt'), Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join(''));
      git('add', '.gitignore');
      git('add', 'file.txt');
      git('commit', '-m', 'initial');
      const lines = readFileSync(join(cwd, 'file.txt'), 'utf8').split('\n');
      lines[2] = 'recent overlapping landing';
      writeFileSync(join(cwd, 'file.txt'), lines.join('\n'));
      git('add', 'file.txt');
      git('commit', '-m', 'overlap landing (#28864)');
      const baseTip = git('rev-parse', 'HEAD');
      git('switch', '-c', 'feature');
      const featureLines = readFileSync(join(cwd, 'file.txt'), 'utf8').split('\n');
      featureLines[25] = 'reviewed feature change';
      writeFileSync(join(cwd, 'file.txt'), featureLines.join('\n'));
      git('add', 'file.txt');
      git('commit', '-m', 'feature change');
      const head = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', baseTip);

      const reviewDir = join(cwd, '.state', 'review-results');
      mkdirSync(reviewDir, { recursive: true });
      const reviewResult = join(reviewDir, `card-28865-${head.slice(0, 12)}.json`);
      // PRLAND-ACP-CLAUDE-ALLOW — the production `pr land --expected-head` path must accept a
      // same-head review that ran on acp:claude, and must still refuse an invalid one below.
      writeFileSync(reviewResult, JSON.stringify({
        pr: 28865, headCommit: head, reviewed: true, verdict: 'pass', mustFix: [], model: 'acp:claude', reviewRoute: 'acp',
      }));
      writeFileSync(join(cwd, '.state', 'overlap.json'), JSON.stringify({ pr: 28865, head, reviewResult }));

      const run: CmdRunner = (command, args, options) => {
        if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') return {
          ok: true,
          out: JSON.stringify({ headRefOid: head, headRefName: 'feature', baseRefName: 'main', state: 'OPEN', isDraft: false, url: 'https://github.com/example/repo/pull/28865' }),
          err: '',
        };
        if (command === 'git' && args[0] === 'ls-remote') return { ok: true, out: `${baseTip}\trefs/heads/main\n`, err: '' };
        const result = spawnSync(command, args, { cwd: options?.cwd ?? cwd, encoding: 'utf8' });
        return { ok: result.status === 0, out: result.stdout ?? '', err: result.stderr ?? '' };
      };
      const code = await runPrLand({ pr: '28865', expectedHead: head, dryRun: true, overlapEvidence: '.state/overlap.json', cwd }, {
        run, resolveBase: () => 'origin/main', currentBranch: () => 'feature', reviewResultsDir: reviewDir,
        out: { log: (line) => messages.push(line), error: (line) => messages.push(line) },
      });

      if (code !== 0) throw new Error(messages.join('\n'));
      expect(code).toBe(0);
      expect(messages.some((line) => line.includes('overlap-evidence: already-ancestor'))).toBe(true);
      expect(messages.some((line) => line.includes('[dry-run] ✓ overlap: evidence accepted'))).toBe(true);

      writeFileSync(reviewResult, JSON.stringify({
        pr: 28865, headCommit: head, reviewed: true, verdict: 'fail', mustFix: ['ACP finding'], model: 'acp:claude', reviewRoute: 'acp',
      }));
      const refusals: string[] = [];
      const refused = await runPrLand({ pr: '28865', expectedHead: head, dryRun: true, overlapEvidence: '.state/overlap.json', cwd }, {
        run, resolveBase: () => 'origin/main', currentBranch: () => 'feature', reviewResultsDir: reviewDir,
        out: { log: (line) => refusals.push(line), error: (line) => refusals.push(line) },
      });
      expect(refused).not.toBe(0);
      expect(refusals.some((line) => line.includes('review-verdict-fail'))).toBe(true);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }, 30_000);
});

/** Injected git seam — the overlap 판정 함수들 read git only through this runner. */
interface GitWorld {
  /** `git ls-remote <remote> refs/heads/main` sha (default BASE_TIP). */
  lsRemote?: string;
  /** `git rev-parse refs/remotes/origin/main` sha (default BASE_TIP). */
  localRef?: string;
  /** `git merge-base --is-ancestor BASE_TIP HEAD` (default true). */
  baseAncestor?: boolean;
  /** `git merge-base --is-ancestor GATE_BASE …` (default true). */
  gateAncestor?: boolean;
  /** `git merge-base BASE_TIP HEAD` (default FORK). */
  fork?: string;
  /** `git diff --name-only <fork> HEAD` — the PR's changed files. */
  prFiles?: readonly string[];
  /** `git log --name-only GATE_BASE..BASE_TIP` window commits and the files they touch. */
  window?: ReadonlyArray<{ sha: string; files: readonly string[] }>;
}

function gitFor(world: GitWorld = {}): CmdRunner {
  return (command, args) => {
    if (command !== 'git' || args.length === 0) return { ok: false, out: '', err: `unexpected ${command}` };
    const sub = args[0] ?? '';
    if (sub === 'ls-remote') return { ok: true, out: `${world.lsRemote ?? BASE_TIP}\trefs/heads/main\n`, err: '' };
    if (sub === 'rev-parse') return { ok: true, out: `${world.localRef ?? BASE_TIP}\n`, err: '' };
    if (sub === 'merge-base' && args[1] === '--is-ancestor') {
      const ok = args[2] === BASE_TIP && args[3] === HEAD ? (world.baseAncestor ?? true)
        : args[2] === GATE_BASE ? (world.gateAncestor ?? true)
        : false;
      return { ok, out: '', err: ok ? '' : 'not an ancestor' };
    }
    if (sub === 'merge-base') return { ok: true, out: `${world.fork ?? FORK}\n`, err: '' };
    if (sub === 'cat-file') return { ok: true, out: '', err: '' };
    if (sub === 'diff') return { ok: true, out: `${(world.prFiles ?? ['src/cli/pr-cli.ts']).join('\n')}\n`, err: '' };
    if (sub === 'log') {
      const commits = world.window ?? [{ sha: WINDOW_COMMIT, files: ['docs/unrelated.md'] }];
      return { ok: true, out: `${commits.map(({ sha, files }) => `${COMMIT_MARK}${sha}\n${files.join('\n')}`).join('\n')}\n`, err: '' };
    }
    return { ok: false, out: '', err: `unexpected git ${sub}` };
  };
}

describe('PR land review filename head prefix', () => {
  test('accepts a decimal string PR in overlap evidence and still rejects another PR', () => {
    const run: CmdRunner = () => ({ ok: true, out: '', err: '' });
    const verify = (pr: unknown, expectedPr = PR) => verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr: expectedPr, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo', run,
      reviewResultsDir: '/state/review-results', overlappingLandings: ['abcdef1234567'],
      listDir: () => [`card-${PR}-${HEAD.slice(0, 12)}.json`], reviewMtime: () => 1, reviewRealPath: (path) => path,
      readFile: (path) => path === '/evidence.json'
        ? JSON.stringify({ pr, head: HEAD, reviewResult: `/state/review-results/card-${PR}-${HEAD.slice(0, 12)}.json` })
        : review(HEAD),
    });
    expect(verify(String(PR))).toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(verify(`0${PR}`)).toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(verify(String(PR + 1))).toEqual({ ok: false, reason: `evidence-pr-mismatch: ${PR + 1} ≠ ${PR}` });
    expect(verify(`${PR}x`)).toEqual({ ok: false, reason: `evidence-pr-mismatch: ${PR}x ≠ ${PR}` });
    expect(verify('0')).toEqual({ ok: false, reason: `evidence-pr-mismatch: 0 ≠ ${PR}` });
    expect(verify('9007199254740993', 9007199254740992)).toEqual({
      ok: false, reason: 'evidence-pr-mismatch: 9007199254740993 ≠ 9007199254740992',
    });
  });

  test('accepts a 10-character filename prefix only when review headCommit exactly matches', () => {
    expect(check(HEAD.slice(0, 10), HEAD)).toMatchObject({ ok: true, mode: 'already-ancestor' });
  });

  test('rejects a matching head-10 filename when review headCommit differs using the existing reason', () => {
    const result = check(HEAD.slice(0, 10), 'f'.repeat(40));
    expect(result).toEqual({ ok: false, reason: 'review-head-mismatch' });
  });

  test('rejects a different full head even when its first 10 characters match', () => {
    const collidingHead = `${HEAD.slice(0, 10)}${'f'.repeat(30)}`;
    expect(check(HEAD.slice(0, 10), collidingHead)).toEqual({ ok: false, reason: 'review-head-mismatch' });
  });

  test('retains the existing standard 12-character filename behavior', () => {
    expect(check(HEAD.slice(0, 12), HEAD)).toMatchObject({ ok: true, mode: 'already-ancestor' });
  });

  test('does not accept a filename head prefix shorter than 10 characters', () => {
    expect(check(HEAD.slice(0, 9), HEAD)).toEqual({ ok: false, reason: 'review-path-not-for-this-pr-head' });
  });

  test('accepts a full 40-character head as filename suffix', () => {
    expect(check(HEAD, HEAD)).toMatchObject({ ok: true, mode: 'already-ancestor' });
  });

  test('rejects a 41-character filename head suffix', () => {
    expect(check(`${HEAD}a`, HEAD)).toEqual({ ok: false, reason: 'review-path-not-for-this-pr-head' });
  });

  test('rejects another PR in the filename or the review body', () => {
    expect(check(HEAD.slice(0, 10), HEAD, PR + 1)).toEqual({ ok: false, reason: 'review-path-not-for-this-pr-head' });
    expect(check(HEAD.slice(0, 10), HEAD, PR, PR + 1)).toEqual({ ok: false, reason: 'review-pr-mismatch' });
  });

  test('automatic lookup accepts head-10 with matching JSON and rejects a different full head', () => {
    const name = `card-${PR}-${HEAD.slice(0, 10)}.json`;
    const automatic = (contentHead: string) => verifyAncestorAutoPass({
      pr: PR, expectedHead: HEAD, cwd: '/repo', reviewResultsDir: '/state/review-results',
      overlappingLandings: ['abcdef1234567'],
      run: () => ({ ok: true, out: '', err: '' }),
      listDir: () => [name],
      readFile: () => review(contentHead),
    });
    expect(automatic(HEAD)).toEqual({
      ok: true, mode: 'already-ancestor-auto', reviewResult: `/state/review-results/${name}`,
    });
    expect(automatic('f'.repeat(40))).toEqual({ ok: false, reason: 'review-head-mismatch' });
    expect(automatic(`${HEAD.slice(0, 10)}${'f'.repeat(30)}`)).toEqual({ ok: false, reason: 'review-head-mismatch' });
  });

  test('automatic lookup ignores another PR and head prefixes shorter than 10', () => {
    const result = verifyAncestorAutoPass({
      pr: PR, expectedHead: HEAD, cwd: '/repo', reviewResultsDir: '/state/review-results',
      overlappingLandings: ['abcdef1234567'],
      run: () => ({ ok: true, out: '', err: '' }),
      listDir: () => [`card-${PR + 1}-${HEAD.slice(0, 10)}.json`, `card-${PR}-${HEAD.slice(0, 9)}.json`],
      readFile: () => review(HEAD),
    });
    expect(result).toEqual({ ok: false, reason: 'review-missing' });
  });
});

describe('review provider evidence', () => {
  const name = `card-${PR}-${HEAD.slice(0, 12)}.json`;
  const path = `/state/review-results/${name}`;
  const inspect = (body: Record<string, unknown>, automatic = false) => {
    const input = {
      pr: PR, expectedHead: HEAD, cwd: '/repo', run: (() => ({ ok: true, out: '', err: '' })) as CmdRunner,
      readFile: (file: string) => file === '/evidence.json'
        ? JSON.stringify({ pr: PR, head: HEAD, reviewResult: path })
        : JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'pass', mustFix: [], ...body }),
      reviewResultsDir: '/state/review-results', listDir: () => [name], overlappingLandings: ['abcdef1234567'],
    };
    return automatic ? verifyAncestorAutoPass(input) : verifyOverlapEvidence({ ...input, evidencePath: '/evidence.json', remote: 'origin', branch: 'main', reviewMtime: () => 1, reviewRealPath: (file) => file });
  };

  test('warns the user about requested versus actual provider on both landing paths without altering the evidence format', () => {
    const warnings: string[] = [];
    const old = console.warn;
    console.warn = (line) => { warnings.push(line); };
    try {
      const mismatched = { requestedModel: 'openrouter/z-ai/glm-5.3', actualBackend: 'acp:grok', model: 'acp:grok', reviewRoute: 'acp-fallback' };
      expect(inspect(mismatched)).toEqual({ ok: true, mode: 'already-ancestor', reviewResult: path });
      expect(inspect(mismatched, true)).toEqual({ ok: true, mode: 'already-ancestor-auto', reviewResult: path });
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain('requestedModel=openrouter/z-ai/glm-5.3 actualBackend=acp:grok model=acp:grok reviewRoute=acp-fallback');
      expect(inspect({ requestedModel: 'openrouter/z-ai/glm-5.3', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'api' })).toMatchObject({ ok: true });
      expect(inspect({ requestedModel: 'acp:grok/grok-4', actualBackend: 'acp:grok', model: 'acp:grok/grok-4', reviewRoute: 'acp' })).toMatchObject({ ok: true });
      expect(warnings).toHaveLength(2);
      expect(inspect({ requestedModel: 'acp:grok/grok-4', actualBackend: 'acp:grok', model: 'acp:grok/grok-4', reviewRoute: 'acp-fallback' })).toMatchObject({ ok: true });
      expect(warnings.at(-1)).toContain('reviewRoute=acp-fallback');
      expect(inspect({ requestedModel: 'openrouter/z-ai/glm-5.3', actualBackend: 'openai', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'api' })).toMatchObject({ ok: true });
      expect(warnings.at(-1)).toContain('actualBackend=openai');
      expect(inspect({ requestedModel: 'openrouter/z-ai/glm-5.3', model: 'openrouter/other/model', reviewRoute: 'api' })).toMatchObject({ ok: true });
      expect(warnings.at(-1)).toContain('model=openrouter/other/model');
      expect(inspect({ requestedModel: 'openrouter/z-ai/glm-5.3', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'acp' })).toMatchObject({ ok: true });
      expect(warnings.at(-1)).toContain('reviewRoute=acp');
      expect(inspect({ requestedModel: 'openrouter/z-ai/glm-5.3', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'api', respondedProvider: 'openrouter', respondedModel: 'z-ai/glm-5.3' })).toMatchObject({ ok: true });
      expect(warnings).toHaveLength(6);
      expect(inspect({ requestedModel: 'openrouter/z-ai/glm-5.3', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'api', respondedProvider: 'openai', respondedModel: 'z-ai/glm-5.3' })).toMatchObject({ ok: true });
      expect(warnings.at(-1)).toContain('respondedProvider=openai');
      expect(inspect({ requestedModel: 'openrouter/z-ai/glm-5.3', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'api', respondedProvider: 'openrouter', respondedModel: 'other/model' })).toMatchObject({ ok: true });
      expect(warnings.at(-1)).toContain('respondedModel=other/model');
      expect(inspect({ requestedModel: 'openrouter/z-ai/glm-5.3', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'api', respondedModel: 'other/model' })).toMatchObject({ ok: true });
      expect(warnings.at(-1)).toContain('respondedModel=other/model');
      const beforeBare = warnings.length;
      expect(inspect({ requestedModel: 'claude-sonnet-4', model: 'claude-sonnet-4', reviewRoute: 'api', respondedProvider: 'anthropic', respondedModel: 'claude-sonnet-4' })).toMatchObject({ ok: true });
      expect(inspect({ requestedModel: 'gpt-6-sol', model: 'gpt-6-sol', reviewRoute: 'api', respondedProvider: 'openai-codex', respondedModel: 'gpt-6-sol' })).toMatchObject({ ok: true });
      expect(warnings).toHaveLength(beforeBare);
    } finally { console.warn = old; }
  });

  test('acp:claude pass on the same head is landing evidence on both landing paths', () => {
    const old = console.warn;
    console.warn = () => undefined;
    try {
      for (const body of [
        { model: 'acp:claude', reviewRoute: 'acp' },
        { model: 'acp:claude/opus', reviewRoute: 'acp' },
        { actualBackend: 'acp:claude/opus', reviewRoute: 'acp' },
        { requestedModel: 'openrouter/z-ai/glm-5.3', actualBackend: 'acp:claude', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'acp-fallback' },
        { reviewRoute: 'acp-fallback', fallbackBackend: 'claude' },
      ]) {
        expect(inspect(body)).toEqual({ ok: true, mode: 'already-ancestor', reviewResult: path });
        expect(inspect(body, true)).toEqual({ ok: true, mode: 'already-ancestor-auto', reviewResult: path });
      }
    } finally { console.warn = old; }
  });

  test('an acp:claude review that breaks the landing contract stays rejected', () => {
    for (const body of [
      { model: 'acp:claude', reviewRoute: 'acp', verdict: 'fail', mustFix: ['ACP finding'] },
      { model: 'acp:claude', reviewRoute: 'acp', verdict: 'warn', mustFix: ['one finding'] },
      { model: 'acp:claude', reviewRoute: 'acp', reviewed: false, verdict: null },
      { model: 'acp:claude/opus', reviewRoute: 'acp', headCommit: 'f'.repeat(40) },
    ]) {
      expect(inspect(body).ok).toBe(false);
      expect(inspect(body, true).ok).toBe(false);
    }
    expect(inspect({ model: 'acp:claude', reviewRoute: 'acp', headCommit: 'f'.repeat(40) }))
      .toEqual({ ok: false, reason: 'review-head-mismatch' });
  });
});

describe('PRLAND-ACP-CLAUDE-ALLOW: same-head acp:claude evidence and superseded exclusion', () => {
  const dir = STD_DIR;
  const claudeFail = `card-R3-${PR}-${HEAD.slice(0, 12)}.json`;
  const glmPass = `card-R4-${PR}-${HEAD.slice(0, 12)}.json`;
  const claudePass = `card-R5-${PR}-${HEAD.slice(0, 12)}.json`;
  const staleHead = 'a'.repeat(40);
  const staleName = `card-R6-${PR}-${staleHead.slice(0, 12)}.json`;
  const invalidName = `card-R7-${PR}-${HEAD.slice(0, 12)}.json`;
  const unreviewedName = `card-R8-${PR}-${HEAD.slice(0, 12)}.json`;
  const body = (extra: Record<string, unknown>) => JSON.stringify({
    pr: PR, headCommit: HEAD, reviewed: true, verdict: 'pass', mustFix: [], ...extra,
  });
  const bodies: Record<string, string> = {
    [claudeFail]: body({ verdict: 'fail', mustFix: ['ACP finding'], model: 'acp:claude', reviewRoute: 'acp' }),
    [glmPass]: body({ requestedModel: 'openrouter/z-ai/glm-5.3', model: 'openrouter/z-ai/glm-5.3', reviewRoute: 'api' }),
    [claudePass]: body({ actualBackend: 'acp:claude', model: 'acp:claude/opus', reviewRoute: 'acp' }),
    [staleName]: JSON.stringify({ pr: PR, headCommit: staleHead, reviewed: true, verdict: 'pass', mustFix: [], model: 'acp:claude', reviewRoute: 'acp' }),
    [invalidName]: body({ verdict: 'fail', mustFix: ['ACP finding'], model: 'acp:claude', reviewRoute: 'acp' }),
    [unreviewedName]: body({ reviewed: false, verdict: null, model: 'acp:claude', reviewRoute: 'acp' }),
  };
  /** Production entry path ① — the explicit `--overlap-evidence` selector. */
  const explicit = (options: {
    reviewResult: string;
    names?: readonly string[];
    supersedes?: unknown;
    followupPr?: unknown;
    mtimes?: Record<string, number>;
  }) => verifyOverlapEvidence({
    evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
    run: (command, args) => command === 'gh' && args[0] === 'pr' && args[1] === 'view'
      ? { ok: true, out: JSON.stringify({ state: 'OPEN' }), err: '' }
      : { ok: true, out: '', err: '' },
    reviewResultsDir: dir,
    listDir: () => [...(options.names ?? [options.reviewResult])],
    reviewMtime: (path) => options.mtimes?.[basename(path)] ?? 20,
    reviewRealPath: (path) => path,
    readFile: (path) => path === '/evidence.json'
      ? JSON.stringify({
        pr: PR, head: HEAD, reviewResult: `${dir}/${options.reviewResult}`,
        supersedes: options.supersedes, followupPr: options.followupPr,
      })
      : bodies[basename(path)] ?? body({}),
    overlappingLandings: ['abcdef1234567'],
  });
  /** Production entry path ② — the automatic same-head lookup when no evidence file exists. */
  const automatic = (names: readonly string[]) => verifyAncestorAutoPass({
    pr: PR, expectedHead: HEAD, cwd: '/repo', reviewResultsDir: dir,
    overlappingLandings: ['abcdef1234567'],
    run: () => ({ ok: true, out: '', err: '' }),
    listDir: () => [...names],
    readFile: (path) => bodies[basename(path)] ?? body({}),
  });

  test('(a) the same-head forbidden FAIL is excluded as superseded and the later GLM pass lands', () => {
    expect(explicit({
      reviewResult: glmPass, names: [glmPass, claudeFail],
      mtimes: { [glmPass]: 20, [claudeFail]: 10 },
      supersedes: [{ reviewResult: `${dir}/${claudeFail}`, reason: 'review-verdict-fail' }],
      followupPr: PR + 1,
    })).toEqual({ ok: true, mode: 'already-ancestor', reviewResult: `${dir}/${glmPass}` });
    expect(explicit({ reviewResult: glmPass, names: [glmPass, claudeFail], mtimes: { [glmPass]: 20, [claudeFail]: 10 } }))
      .toEqual({ ok: false, reason: `review-attempt-not-superseded: ${claudeFail} (review-verdict-fail)` });
  });

  test('(b) a same-head acp:claude PASS lands on both production entry paths', () => {
    expect(explicit({ reviewResult: claudePass, names: [claudePass] }))
      .toEqual({ ok: true, mode: 'already-ancestor', reviewResult: `${dir}/${claudePass}` });
    expect(explicit({ reviewResult: glmPass, names: [claudePass, glmPass] }))
      .toEqual({ ok: true, mode: 'already-ancestor', reviewResult: `${dir}/${glmPass}` });
    expect(automatic([claudePass])).toEqual({ ok: true, mode: 'already-ancestor-auto', reviewResult: `${dir}/${claudePass}` });
  });

  test('(c) a stale-head review is refused on both production entry paths', () => {
    expect(explicit({ reviewResult: staleName, names: [staleName] }))
      .toEqual({ ok: false, reason: 'review-path-not-for-this-pr-head' });
    expect(automatic([staleName])).toEqual({ ok: false, reason: 'review-missing' });
  });

  test('(d) fail-closed stays when no valid same-head review exists', () => {
    expect(explicit({ reviewResult: invalidName, names: [invalidName] }))
      .toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(explicit({ reviewResult: unreviewedName, names: [unreviewedName] }))
      .toEqual({ ok: false, reason: 'review-not-reviewed' });
    expect(automatic([])).toEqual({ ok: false, reason: 'review-missing' });
    expect(automatic([invalidName])).toEqual({ ok: false, reason: 'review-verdict-fail' });
  });
});

describe('explicit review attempt selection', () => {
  const dir = '/state/review-results';
  const selected = `card-R4-${PR}-${HEAD.slice(0, 12)}.json`;
  const failed = `card-R3-${PR}-${HEAD.slice(0, 12)}.json`;
  const extra = `card-R2-${PR}-${HEAD.slice(0, 12)}.json`;
  const priorFinding = '비차단 실물 요청의 결과가 같은 requestId로 다시 조회되어야 한다';
  const evidence = (supersedes?: unknown, followupPr?: unknown) => JSON.stringify({
    pr: PR, head: HEAD, reviewResult: `${dir}/${selected}`, supersedes, followupPr,
  });
  const runCase = (options: { supersedes?: unknown; followupPr?: unknown; names?: string[]; followupState?: string; selectedHead?: string; failedHead?: string; failedTime?: number; failedVerdict?: unknown; selectedResolvedPrior?: unknown; selectedIntent?: string; selectedStatus?: string; failedMustFix?: unknown[] } = {}) => {
    const names = options.names ?? [selected, failed];
    const run: CmdRunner = (command, args) => command === 'gh' && args[0] === 'pr'
      ? { ok: true, out: JSON.stringify({ state: options.followupState ?? 'OPEN' }), err: '' }
      : { ok: true, out: '', err: '' };
    return verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo', run,
      reviewResultsDir: dir,
      overlappingLandings: ['abcdef1234567'], listDir: () => names, reviewRealPath: (path) => path,
      reviewMtime: (path) => path.endsWith(selected) ? 20 : (options.failedTime ?? 10),
      readFile: (path) => path === '/evidence.json' ? evidence(options.supersedes, options.followupPr)
        : path.endsWith(selected) ? JSON.stringify({ pr: PR, headCommit: options.selectedHead ?? HEAD, reviewed: true,
          verdict: 'warn', mustFix: [], status: options.selectedStatus, resolvedPrior: options.selectedResolvedPrior, intent: options.selectedIntent })
          : JSON.stringify({ pr: PR, headCommit: options.failedHead ?? HEAD, reviewed: true,
            verdict: options.failedVerdict === undefined ? 'fail' : options.failedVerdict, mustFix: options.failedMustFix ?? [priorFinding] }),
    });
  };
  const replacement = [{ reviewResult: `${dir}/${failed}`, reason: 'review-verdict-fail' }];

  test('fails closed on an old same-head FAIL unless explicitly superseded with an OPEN follow-up', () => {
    expect(runCase()).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ supersedes: replacement, followupPr: PR + 1 })).toMatchObject({ ok: true, mode: 'already-ancestor' });
  });

  test('accepts a later same-head mf0 review that names every prior FAIL finding as resolved', () => {
    expect(runCase({
      selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }],
    })).toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(runCase({ selectedResolvedPrior: [priorFinding] })).toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(runCase({ selectedResolvedPrior: [`${failed}: ${priorFinding}`] }))
      .toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(runCase({ selectedResolvedPrior: [`Background: ${failed}: ${priorFinding}`] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedResolvedPrior: [`${failed}: ${priorFinding.replace('requestId', 'requestid')}`] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Resolved prior review findings:\n- ${failed}: ${priorFinding.replace('requestId', 'requestid')}` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({
      supersedes: [{ reviewResult: `${dir}/${failed}`, reason: 'review-verdict-null' }],
      selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }],
    })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
  });

  test('accepts the explicit resolved-prior intent block and rejects partial or unrelated resolution', () => {
    const intent = `Resolved prior review findings:\n- ${failed}: ${priorFinding}`;
    expect(runCase({ selectedIntent: intent })).toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(runCase({ selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }],
      selectedIntent: 'status: pending' }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `${intent}\nstatus: pending` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Background: ${failed}: ${priorFinding}\nResolved prior review findings:\n- ${failed}: another finding` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Resolved prior review findings:\n- ${failed}: ${priorFinding} remains unresolved` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Resolved prior review findings:\n- ${failed}: ${priorFinding} is not resolved` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Resolved prior review findings:\n- ${failed}: ${priorFinding} is not-resolved` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Resolved prior review findings:\n- ${failed}: ${priorFinding} is not yet resolved` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Resolved prior review findings:\n- ${failed}: ${priorFinding} is not-fixed` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Resolved prior review findings:\n- ${failed}: ${priorFinding} (status: pending)` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `${intent}\n- ${failed}: ${priorFinding} not-addressed` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({
      selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding, `${priorFinding} remains unresolved`] }],
    })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedResolvedPrior: [
      { reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] },
      { reviewResult: `${dir}/${failed}`, resolved: false, mustFix: [priorFinding] },
    ] })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedResolvedPrior: [
      { reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] },
      { reviewResult: `${dir}/${failed}`, status: 'open', mustFix: [priorFinding] },
    ] })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({
      selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [`${priorFinding} not yet resolved`] }],
    })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({
      selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [`${priorFinding} not-addressed`] }],
    })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedResolvedPrior: [`${failed}: ${priorFinding} remains unresolved`] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [`${priorFinding} remains unresolved`] }] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: ['other finding'] }] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedResolvedPrior: [{ reviewResult: `${dir}/${extra}`, mustFix: [priorFinding] }] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: `Resolved prior review findings:\n- ${priorFinding}` }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }], failedHead: 'f'.repeat(40) }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({
      failedMustFix: [priorFinding, '두 번째 독립 must-fix'],
      selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }],
    })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    expect(runCase({ selectedIntent: intent, failedTime: 30 }))
      .toEqual({ ok: false, reason: 'review-selected-not-later-than-failure' });
  });

  test('REVIEW-SUPERSEDE-SAME-HEAD: keeps the explicit same-head resolution and refuses the two contradiction axes', () => {
    const intent = `Resolved prior review findings:\n- ${failed}: ${priorFinding}`;
    // (a) A same-head FAIL that a later mf0 review explicitly resolves stays landable.
    expect(runCase({ selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }] }))
      .toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(runCase({ selectedResolvedPrior: true, selectedIntent: intent }))
      .toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(runCase({ selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }], selectedStatus: 'resolved' }))
      .toMatchObject({ ok: true, mode: 'already-ancestor' });
    // (b) `resolvedPrior: true` cannot coexist with a separate OPEN/PENDING status on the same record.
    for (const selectedStatus of ['pending', 'open']) {
      expect(runCase({ selectedResolvedPrior: true, selectedIntent: intent, selectedStatus }))
        .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
      expect(runCase({ selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }], selectedStatus }))
        .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    }
    // (c) A sentence-form `status open/pending` inside the intent refuses the same landing.
    for (const suffix of ['status pending', 'status open', 'Review status open — awaiting re-run']) {
      expect(runCase({
        selectedResolvedPrior: [{ reviewResult: `${dir}/${failed}`, mustFix: [priorFinding] }],
        selectedIntent: `${intent}\n${suffix}`,
      })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
      expect(runCase({ selectedResolvedPrior: true, selectedIntent: `${intent}\n${suffix}` }))
        .toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
    }
  });

  test('rejects unlisted failures and a closed or absent follow-up', () => {
    expect(runCase({ supersedes: replacement, followupPr: PR + 1, names: [selected, failed, extra] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining(extra) });
    expect(runCase({ supersedes: replacement })).toEqual({ ok: false, reason: 'review-followup-pr-invalid' });
    expect(runCase({ supersedes: replacement, followupPr: PR + 1, followupState: 'MERGED' }))
      .toEqual({ ok: false, reason: 'review-followup-pr-not-open' });
  });

  test('does not supersede a review whose verdict was never measured', () => {
    expect(runCase({
      failedVerdict: null,
      supersedes: [{ reviewResult: `${dir}/${failed}`, reason: 'review-verdict-null' }],
      followupPr: PR + 1,
    })).toEqual({ ok: false, reason: `review-supersedes-not-failed: ${failed} (review-verdict-null)` });
  });

  test('rejects a selected review with the wrong head even when the old failure is listed', () => {
    expect(runCase({ supersedes: replacement, followupPr: PR + 1, selectedHead: 'f'.repeat(40) }))
      .toEqual({ ok: false, reason: 'review-head-mismatch' });
  });

  test('rejects an older selected PASS that precedes the failure, or unmeasured attempts', () => {
    expect(runCase({ supersedes: replacement, followupPr: PR + 1, failedTime: 30 }))
      .toEqual({ ok: false, reason: 'review-selected-not-later-than-failure' });
    const unmeasured = verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
      reviewResultsDir: dir,
      run: () => ({ ok: true, out: '', err: '' }), overlappingLandings: ['abcdef1234567'],
      readFile: (path) => path === '/evidence.json' ? evidence() : review(HEAD),
      listDir: undefined as unknown as (dir: string) => readonly string[], reviewMtime: () => 20, reviewRealPath: (path) => path,
    });
    expect(unmeasured).toEqual({ ok: false, reason: 'review-attempts-unmeasured' });
  });

  test('rejects a selected review kept outside the standard review directory', () => {
    const result = verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
      reviewResultsDir: dir, run: () => ({ ok: true, out: '', err: '' }), overlappingLandings: ['abcdef1234567'],
      listDir: () => [selected], reviewMtime: () => 20, reviewRealPath: (path) => path,
      readFile: (path) => path === '/evidence.json'
        ? JSON.stringify({ pr: PR, head: HEAD, reviewResult: `/other/review-results/${selected}` }) : review(HEAD),
    });
    expect(result).toEqual({ ok: false, reason: 'review-selected-outside-standard-dir' });
  });

  test('rejects a symlinked review whose physical file leaves the standard directory', () => {
    const result = verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
      reviewResultsDir: dir, run: () => ({ ok: true, out: '', err: '' }), overlappingLandings: ['abcdef1234567'],
      listDir: () => [selected], reviewMtime: () => 20,
      reviewRealPath: (path) => path.endsWith(selected) ? `/other/${selected}` : path,
      readFile: (path) => path === '/evidence.json' ? evidence() : review(HEAD),
    });
    expect(result).toEqual({ ok: false, reason: 'review-file-outside-standard-dir' });
  });

  test('rejects a standard review directory symlinked to a different physical directory', () => {
    const result = verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
      reviewResultsDir: dir, run: () => ({ ok: true, out: '', err: '' }), overlappingLandings: ['abcdef1234567'],
      listDir: () => [selected], reviewMtime: () => 20,
      reviewRealPath: (path) => path === dir ? '/other/reviews' : path,
      readFile: (path) => path === '/evidence.json' ? evidence() : review(HEAD),
    });
    expect(result).toEqual({ ok: false, reason: 'review-standard-dir-symlink' });
  });
});

describe('official OP review waiver fixtures', () => {
  const fixtureDir = join(import.meta.dir, 'fixtures/review-loop-breaker');
  const runPlainZeroFinding = (options: { failed?: boolean; priorFailed?: boolean; priorFailedNoFindings?: boolean; mutate?: (record: Record<string, unknown>) => void } = {}) => {
    const pr = 37150;
    const head = 'c'.repeat(40);
    const selected = `opwaiver-${pr}-${head.slice(0, 12)}.json`;
    const failed = `card-${pr}-${head.slice(0, 12)}.json`;
    const priorHead = 'b'.repeat(40);
    const priorFailed = `card-${pr}-${priorHead.slice(0, 12)}.json`;
    const selectedPath = `${STD_DIR}/${selected}`;
    const failedPath = `${STD_DIR}/${failed}`;
    const priorFailedPath = `${STD_DIR}/${priorFailed}`;
    const record: Record<string, unknown> = { pr, headCommit: head, reviewed: true, verdict: 'pass', mustFix: [],
      reviewer: 'OP-waiver', model: 'none', waiver: { by: 'OP', approvedBy: 'OP #9799',
        headTestRun: { sha: head, command: 'bun test exact-head', pass: 2, fail: 0, exit: 0 }, dispositions: [] } };
    options.mutate?.(record);
    return verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr, expectedHead: head, remote: 'origin', branch: 'main', cwd: '/repo',
      run: () => ({ ok: true, out: '', err: '' }), reviewResultsDir: STD_DIR,
      listDir: () => [selected, ...(options.failed ? [failed] : []), ...(options.priorFailed || options.priorFailedNoFindings ? [priorFailed] : [])],
      reviewMtime: (path) => path === selectedPath ? 20 : 10, reviewRealPath: (path) => path,
      readFile: (path) => path === '/evidence.json' ? JSON.stringify({ pr, head, reviewResult: selectedPath })
        : path === selectedPath ? JSON.stringify(record)
          : path === failedPath ? JSON.stringify({ pr, headCommit: head, reviewed: true, verdict: 'fail', mustFix: ['real defect'] })
            : path === priorFailedPath ? JSON.stringify({ pr, headCommit: priorHead, reviewed: true, verdict: 'fail', mustFix: options.priorFailedNoFindings ? [] : ['earlier real defect'] })
            : (() => { throw new Error(`unexpected review path: ${path}`); })(),
      overlappingLandings: ['abcdef1234567'],
    });
  };
  const cases = [
    'opwaiver-32853-bd8f73595c83.json',
    'opwaiver-33097-1cc85900413c.json',
    'opwaiver-33106-972f31e4a3ca.json',
    'opwaiver-32646-1694ccc7a170.json',
    'opwaiver-33113-3ab51f05968f.json',
  ];

  test('plain OP waiver with zero findings and exact-head passing tests may land across overlap', () => {
    expect(runPlainZeroFinding()).toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(runPlainZeroFinding({ mutate: (record) => { delete (record.waiver as Record<string, unknown>).dispositions; } }))
      .toMatchObject({ ok: true, mode: 'already-ancestor' });
  });

  test('plain OP waiver cannot hide a real same-head FAIL or claim an undisposed review', () => {
    expect(runPlainZeroFinding({ failed: true }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-dispositions-missing' });
    expect(runPlainZeroFinding({ priorFailed: true }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-dispositions-missing' });
    expect(runPlainZeroFinding({ priorFailedNoFindings: true }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-dispositions-missing' });
    expect(runPlainZeroFinding({ mutate: (record) => { (record.waiver as Record<string, unknown>).adjudicates = 'card-37150-cccccccccccc.json'; } }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-dispositions-missing' });
    expect(runPlainZeroFinding({ mutate: (record) => { (record.waiver as Record<string, unknown>).dispositions = 'none'; } }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-dispositions-missing' });
  });

  test('plain OP waiver still needs approval, exact-head tests and a PASS with zero must-fix', () => {
    expect(runPlainZeroFinding({ mutate: (record) => { (record.waiver as Record<string, unknown>).approvedBy = ''; } }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-approval-missing' });
    expect(runPlainZeroFinding({ mutate: (record) => { ((record.waiver as Record<string, unknown>).headTestRun as Record<string, unknown>).sha = 'd'.repeat(40); } }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-head-test-missing' });
    expect(runPlainZeroFinding({ mutate: (record) => { record.mustFix = ['real defect']; } }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-zero-finding-invalid' });
  });
  const runFixture = (name: string, mutate?: (value: Record<string, unknown>) => void, includeSupersedes = false) => {
    const selectedText = readFileSync(join(fixtureDir, name), 'utf8');
    const selectedRecord = JSON.parse(selectedText) as Record<string, unknown>;
    if (mutate) mutate(selectedRecord);
    const text = JSON.stringify(selectedRecord);
    const pr = Number(selectedRecord.pr);
    const head = String(selectedRecord.head ?? selectedRecord.headCommit);
    const selectedName = name;
    const priorName = pr === 33097 ? 'pr-33097-1cc85900413c.json' : undefined;
    const names = [selectedName, ...(priorName ? [priorName] : [])];
    const selectedPath = `${STD_DIR}/${selectedName}`;
    const evidencePath = '/evidence.json';
    const evidence = JSON.stringify({ pr, head, reviewResult: selectedPath,
      ...(includeSupersedes && priorName ? { supersedes: [{ reviewResult: `${STD_DIR}/${priorName}`, reason: 'review-verdict-fail' }] } : {}) });
    const run: CmdRunner = () => ({ ok: true, out: '', err: '' });
    return verifyOverlapEvidence({
      evidencePath, pr, expectedHead: head, remote: 'origin', branch: 'main', cwd: '/repo', run,
      reviewResultsDir: STD_DIR, listDir: () => names, reviewMtime: (path) => path.endsWith(selectedName) ? 20 : 10,
      reviewRealPath: (path) => path,
      readFile: (path) => path === evidencePath ? evidence
        : path === selectedPath ? text
          : path.endsWith(priorName ?? '\0') ? readFileSync(join(fixtureDir, priorName!), 'utf8')
            : (() => { throw new Error(`unexpected fixture read: ${path}`); })(),
      overlappingLandings: ['abcdef1234567'],
    });
  };

  const runPriorHeadFixedWaiver = (mutate?: (waiver: Record<string, unknown>, prior: Record<string, unknown>) => void,
    options: { includePrior?: boolean; changedPath?: string } = {}) => {
    const pr = 35341;
    const priorHead = 'a'.repeat(40);
    const currentHead = 'b'.repeat(40);
    const failedName = `pr-${pr}-${priorHead.slice(0, 12)}.json`;
    const selectedName = `opwaiver-${pr}-${currentHead.slice(0, 12)}.json`;
    const failedPath = `${STD_DIR}/${failedName}`;
    const selectedPath = `${STD_DIR}/${selectedName}`;
    const evidencePath = '/evidence.json';
    const prior = { pr, headCommit: priorHead, currentHeadCommit: priorHead, reviewed: true, verdict: 'fail',
      model: 'gpt-6.1-terra', mustFix: ['Lifecycle observer can race the graph transition.'] };
    const waiver: Record<string, unknown> = { by: 'OP', approvedBy: 'OP #77960', adjudicates: failedName,
      headTestRun: { sha: currentHead, command: 'bun test src/cli/pr-land-overlap-evidence.test.ts', pass: 1, fail: 0, exit: 0 },
      dispositions: [{ finding: 1, disposition: 'fixed-after-review', evidence: `src/fixed.ts: repaired the reviewed behavior` }] };
    mutate?.(waiver, prior);
    const selected = { pr, headCommit: currentHead, reviewed: true, verdict: 'pass', mustFix: [], reviewer: 'OP-waiver', model: 'none', waiver };
    const evidence = JSON.stringify({ pr, head: currentHead, reviewResult: selectedPath });
    const run: CmdRunner = (cmd, args) => {
      if (cmd !== 'git') return { ok: false, out: '', err: 'unexpected command' };
      if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return { ok: true, out: '', err: '' };
      if (args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: `${options.changedPath ?? 'src/fixed.ts'}\n`, err: '' };
      return { ok: false, out: '', err: `unexpected git command: ${args.join(' ')}` };
    };
    return verifyOverlapEvidence({
      evidencePath, pr, expectedHead: currentHead, remote: 'origin', branch: 'main', cwd: '/repo', run,
      readFile: (path) => path === evidencePath ? evidence
        : path === selectedPath ? JSON.stringify(selected)
          : path === failedPath ? JSON.stringify(prior) : (() => { throw new Error(`unexpected fixture read: ${path}`); })(),
      reviewResultsDir: STD_DIR,
      listDir: () => [selectedName, ...(options.includePrior === false ? [] : [failedName])],
      reviewMtime: () => 20, reviewRealPath: (path) => path, overlappingLandings: ['abcdef1234567'],
    });
  };

  test('replays copied OP adjudications but accepts only the fixture with linked same-head FAIL evidence', () => {
    const sameHeadPair = 'opwaiver-33097-1cc85900413c.json';
    expect(runFixture(sameHeadPair)).toMatchObject({ ok: true, mode: 'already-ancestor' });
    for (const name of cases.filter((item) => item !== sameHeadPair)) {
      expect(runFixture(name)).toMatchObject({ ok: false, reason: 'review-op-waiver-same-head-failure-missing' });
    }
  });

  test('a complete newer OP adjudication supersedes the same-head FAIL without an OPEN follow-up PR', () => {
    expect(runFixture('opwaiver-33097-1cc85900413c.json', undefined, true))
      .toMatchObject({ ok: true, mode: 'already-ancestor' });
  });

  test('refuses an OP-waiver PASS without exact-head zero-fail test evidence or complete approved dispositions', () => {
    const fixture = 'opwaiver-33097-1cc85900413c.json';
    expect(runFixture(fixture, (value) => {
      const waiver = value.waiver as Record<string, unknown>;
      (waiver.headTestRun as Record<string, unknown>).sha = 'f'.repeat(40);
    }, true)).toMatchObject({ ok: false, reason: 'review-op-waiver-head-test-missing' });
    expect(runFixture(fixture, (value) => {
      const waiver = value.waiver as Record<string, unknown>;
      (waiver.dispositions as Array<Record<string, unknown>>)[0]!.evidence = '';
    }, true)).toMatchObject({ ok: false, reason: 'review-op-waiver-disposition-invalid' });
    expect(runFixture(fixture, (value) => {
      const waiver = value.waiver as Record<string, unknown>;
      waiver.approvedBy = '';
    }, true)).toMatchObject({ ok: false, reason: 'review-op-waiver-approval-missing' });
  });

  test('same-head OP waiver must name the failed review and disposition every finding', () => {
    const fixture = 'opwaiver-33097-1cc85900413c.json';
    expect(runFixture(fixture, (value) => {
      const waiver = value.waiver as Record<string, unknown>;
      waiver.adjudicates = 'a different failed review';
    })).toMatchObject({ ok: false, reason: 'review-op-waiver-same-head-failure-missing' });
    expect(runFixture(fixture, (value) => {
      const waiver = value.waiver as Record<string, unknown>;
      (waiver.dispositions as unknown[]).pop();
    })).toMatchObject({ ok: false, reason: expect.stringContaining('review-attempt-not-superseded') });
  });

  test('accepts an OP waiver over a prior-head Terra FAIL only with exact-head pass and per-finding changed-path evidence', () => {
    expect(runPriorHeadFixedWaiver()).toMatchObject({ ok: true, mode: 'already-ancestor' });
    expect(runPriorHeadFixedWaiver(undefined, { includePrior: false }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-same-head-failure-missing' });
    expect(runPriorHeadFixedWaiver((waiver) => {
      (waiver.dispositions as Array<Record<string, unknown>>)[0]!.disposition = 'already-fixed';
    })).toMatchObject({ ok: false, reason: 'review-op-waiver-same-head-failure-missing' });
    expect(runPriorHeadFixedWaiver(undefined, { changedPath: 'src/unrelated.ts' }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-same-head-failure-missing' });
    expect(runPriorHeadFixedWaiver((_waiver, prior) => { prior.model = 'gpt-6-sol'; }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-same-head-failure-missing' });
    expect(runPriorHeadFixedWaiver((waiver) => {
      (waiver.headTestRun as Record<string, unknown>).sha = 'c'.repeat(40);
    })).toMatchObject({ ok: false, reason: 'review-op-waiver-head-test-missing' });
    expect(runPriorHeadFixedWaiver((waiver) => {
      (waiver.headTestRun as Record<string, unknown>).fail = 1;
    })).toMatchObject({ ok: false, reason: 'review-op-waiver-head-test-missing' });
    expect(runPriorHeadFixedWaiver((waiver) => { waiver.dispositions = []; }))
      .toMatchObject({ ok: false, reason: 'review-op-waiver-dispositions-missing' });
  });

  test('adjudicated review names require an exact filename token', () => {
    const pairFixture = 'opwaiver-33097-1cc85900413c.json';
    expect(runFixture(pairFixture, (value) => {
      const waiver = value.waiver as Record<string, unknown>;
      waiver.adjudicates = 'old note pr-33097-1cc85900413c.json-unrelated-suffix';
    })).toMatchObject({ ok: false, reason: 'review-op-waiver-same-head-failure-missing' });
  });
});

describe('rebased overlap evidence (① re-base · ② re-gate · ③ review)', () => {
  const selectedName = `card-${PR}-${HEAD.slice(0, 12)}.json`;
  const selectedPath = `${STD_DIR}/${selectedName}`;
  const evidence = (gate?: unknown, reviewResult: string = selectedPath, pr: number = PR) =>
    JSON.stringify({ pr, head: HEAD, ...(gate === undefined ? {} : { gate }), reviewResult });
  const passingGate = { head: HEAD, baseCommit: BASE_TIP, passed: true };
  const verify = (options: { evidence?: string; review?: string; world?: GitWorld } = {}) =>
    verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
      run: gitFor(options.world),
      readFile: (path) => path === '/evidence.json' ? (options.evidence ?? evidence(passingGate)) : (options.review ?? review(HEAD)),
      reviewResultsDir: STD_DIR, listDir: () => [selectedName], reviewMtime: () => 1, reviewRealPath: (path) => path,
      overlappingLandings: [],
    });

  test('accepts evidence whose gate passed on the current base tip of the same head', () => {
    expect(verify()).toEqual({ ok: true, mode: 'rebased', baseTip: BASE_TIP, reviewResult: selectedPath });
  });

  test('refuses a head that is not rebased on the remote base tip', () => {
    expect(verify({ world: { baseAncestor: false } })).toMatchObject({
      ok: false, reason: expect.stringContaining('not-rebased:'), baseTip: BASE_TIP,
    });
  });

  test('refuses a missing, failed, mistaken-head or unmeasured gate', () => {
    expect(verify({ evidence: evidence() })).toEqual({ ok: false, reason: 'gate-missing' });
    expect(verify({ evidence: evidence({ head: HEAD, baseCommit: BASE_TIP, passed: false }) }))
      .toEqual({ ok: false, reason: 'gate-not-passed' });
    expect(verify({ evidence: evidence({ head: 'f'.repeat(40), baseCommit: BASE_TIP, passed: true }) }))
      .toEqual({ ok: false, reason: 'gate-head-mismatch' });
    expect(verify({ evidence: evidence({ head: HEAD, baseCommit: 'not-a-sha', passed: true }) }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('gate-base-stale:') });
  });

  test('keeps the PR identity of the evidence itself on the gated path', () => {
    expect(verify({ evidence: evidence(passingGate, selectedPath, PR + 1) }))
      .toEqual({ ok: false, reason: `evidence-pr-mismatch: ${PR + 1} ≠ ${PR}` });
  });

  test('enforces the 10~40 filename head prefix and the full-content head on the gated path', () => {
    expect(verify({ evidence: evidence(passingGate, `${STD_DIR}/card-${PR}-${HEAD.slice(0, 9)}.json`) }))
      .toEqual({ ok: false, reason: 'review-path-not-for-this-pr-head' });
    expect(verify({ review: review('f'.repeat(40)) })).toEqual({ ok: false, reason: 'review-head-mismatch' });
  });

  test('accepts a same-head acp:claude pass on the gated path and still refuses an invalid one', () => {
    expect(verify({ review: JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'pass', mustFix: [], model: 'acp:claude', reviewRoute: 'acp' }) }))
      .toEqual({ ok: true, mode: 'rebased', baseTip: BASE_TIP, reviewResult: selectedPath });
    expect(verify({ review: JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'fail', mustFix: ['ACP finding'], model: 'acp:claude', reviewRoute: 'acp' }) }))
      .toEqual({ ok: false, reason: 'review-verdict-fail' });
  });

  test('only accepts a reviewed pass|warn whose counted must-fix is zero', () => {
    expect(verify({ review: JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'fail', mustFix: [] }) }))
      .toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(verify({ review: JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'warn', mustFix: ['one finding'] }) }))
      .toEqual({ ok: false, reason: 'review-must-fix-1' });
    expect(verify({ review: JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'warn', mustFix: [42] }) }))
      .toEqual({ ok: false, reason: 'review-must-fix-unknown' });
  });
});

describe('advanced base window (OVERLAP-EVIDENCE-BASE-WINDOW)', () => {
  const selectedName = `card-${PR}-${HEAD.slice(0, 12)}.json`;
  const selectedPath = `${STD_DIR}/${selectedName}`;
  const windowEvidence = () => JSON.stringify({
    pr: PR, head: HEAD, gate: { head: HEAD, baseCommit: GATE_BASE, passed: true }, reviewResult: selectedPath,
  });
  const verifyWindow = (world: GitWorld) => verifyOverlapEvidence({
    evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
    run: gitFor(world),
    readFile: (path) => path === '/evidence.json' ? windowEvidence() : review(HEAD),
    reviewResultsDir: STD_DIR, listDir: () => [selectedName], reviewMtime: () => 1, reviewRealPath: (path) => path,
    overlappingLandings: [],
  });

  test('accepts a window whose commits touch none of the PR files', () => {
    expect(verifyWindow({ prFiles: ['src/cli/pr-cli.ts'], window: [{ sha: WINDOW_COMMIT, files: ['docs/unrelated.md'] }] }))
      .toEqual({ ok: true, mode: 'base-advanced-disjoint', baseTip: BASE_TIP, gateBase: GATE_BASE, windowCommits: 1, reviewResult: selectedPath });
  });

  test('refuses a window commit that touches the PR files and asks for a re-judge', () => {
    expect(verifyWindow({ prFiles: ['src/cli/pr-cli.ts'], window: [{ sha: WINDOW_COMMIT, files: ['src/cli/pr-cli.ts'] }] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('base-stale-overlap:'), baseTip: BASE_TIP });
  });

  // 델타 서로소: window 가 PR 이 만진 «테스트 파일 공유» 도 건드리지 않아야 한다.
  test('refuses a window commit that touches the test file named after a PR-changed source file', () => {
    expect(verifyWindow({ prFiles: ['src/cli/pr-cli.ts'], window: [{ sha: WINDOW_COMMIT, files: ['src/cli/pr-cli.test.ts'] }] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('base-stale-overlap:'), baseTip: BASE_TIP });
    expect(verifyWindow({ prFiles: ['src/cli/pr-cli.ts'], window: [{ sha: WINDOW_COMMIT, files: ['src/cli/pr-cli.test.ts'] }] }))
      .toMatchObject({ reason: expect.stringContaining('shared test file') });
  });

  test('refuses a window commit that touches a test file the PR itself changes', () => {
    expect(verifyWindow({ prFiles: ['src/cli/a.test.ts'], window: [{ sha: WINDOW_COMMIT, files: ['src/cli/a.test.ts'] }] }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('base-stale-overlap:') });
  });

  test('still accepts a window that touches only unrelated test files', () => {
    expect(verifyWindow({ prFiles: ['src/cli/pr-cli.ts'], window: [{ sha: WINDOW_COMMIT, files: ['src/cli/other.test.ts'] }] }))
      .toMatchObject({ ok: true, mode: 'base-advanced-disjoint' });
  });
});

describe('same-head error review candidates', () => {
  const errorBody = JSON.stringify({ pr: PR, headCommit: HEAD, error: 'review process cap refusal' });
  const passBody = JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'pass', mustFix: [] });

  test('ignores a same-head error candidate whenever a PASS/WARN mustFix-zero exists', () => {
    const error = `card-error-${PR}-${HEAD.slice(0, 10)}.json`;
    const pass = `card-pass-${PR}-${HEAD.slice(0, 12)}.json`;
    expect(verifyAllSameHeadReviews({
      pr: PR, expectedHead: HEAD, reviewResultsDir: STD_DIR, listDir: () => [error, pass],
      readFile: (path) => basename(path) === error ? errorBody : passBody,
    })).toEqual({ ok: true, reviewResult: `${STD_DIR}/${pass}` });
  });

  test('keeps refusing when same-head error candidates have no valid review', () => {
    const error = `card-error-${PR}-${HEAD.slice(0, 10)}.json`;
    expect(verifyAllSameHeadReviews({
      pr: PR, expectedHead: HEAD, reviewResultsDir: STD_DIR, listDir: () => [error],
      readFile: () => errorBody,
    })).toEqual({ ok: false, reason: 'review-error' });
  });

  test('explicit evidence selects a valid same-head review over an error candidate regardless of mtime', () => {
    const error = `card-error-${PR}-${HEAD.slice(0, 10)}.json`;
    const pass = `card-pass-${PR}-${HEAD.slice(0, 12)}.json`;
    const selected = `${STD_DIR}/${pass}`;
    const run: CmdRunner = () => ({ ok: true, out: '', err: '' });
    expect(verifyOverlapEvidence({
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo', run,
      reviewResultsDir: STD_DIR, listDir: () => [error, pass], reviewMtime: (path) => path.endsWith(error) ? 999 : 1,
      reviewRealPath: (path) => path,
      readFile: (path) => path === '/evidence.json'
        ? JSON.stringify({ pr: PR, head: HEAD, reviewResult: `${STD_DIR}/${error}` })
        : path.endsWith(error) ? errorBody : passBody,
      overlappingLandings: ['abcdef1234567'],
    })).toMatchObject({ ok: true, mode: 'already-ancestor', reviewResult: selected });
  });
});

describe('all same-head reviews decide together (already-ancestor-auto)', () => {
  const decide = (names: readonly string[], bodyFor: (name: string) => string) => verifyAllSameHeadReviews({
    pr: PR, expectedHead: HEAD, reviewResultsDir: STD_DIR,
    listDir: () => [...names], readFile: (path) => bodyFor(basename(path)),
  });
  const passBody = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'pass', mustFix: [], ...extra });

  test('accepts head-10 and full-head filenames from the standard directory', () => {
    const short = `card-${PR}-${HEAD.slice(0, 10)}.json`;
    expect(decide([short], () => passBody())).toEqual({ ok: true, reviewResult: `${STD_DIR}/${short}` });
    const full = `card-${PR}-${HEAD}.json`;
    expect(decide([full], () => passBody())).toEqual({ ok: true, reviewResult: `${STD_DIR}/${full}` });
  });

  // REVIEW-NO-SILENT-GLM-FALLBACK (#38331): the producer marks requested engine ≠ responded engine `invalid: true`.
  test('refuses an invalid (requested ≠ responded engine) review; old and valid new result files still parse', () => {
    const name = `pr-${PR}-${HEAD.slice(0, 12)}.json`;
    const glmAsClaude = passBody({ model: 'openrouter/z-ai/glm-5.3', respondedModel: 'openrouter/z-ai/glm-5.3', reviewRoute: 'api',
      fallbackAttempted: true, claudeFallbackGlm: { model: 'openrouter/z-ai/glm-5.3', glmReviewed: true },
      invalid: true, invalidReason: 'responded-model-mismatch', requestedEngine: 'claude', respondedEngine: 'glm' });
    expect(decide([name], () => glmAsClaude)).toEqual({ ok: false, reason: 'review-invalid-responded-model-mismatch' });
    // An unrecognised reason text is not echoed into the refusal code.
    expect(decide([name], () => passBody({ invalid: true, invalidReason: 'Bad Reason!' })))
      .toEqual({ ok: false, reason: 'review-invalid-unspecified' });
    // Old files (no `invalid`) and new valid files (`invalid: false` ⊕ ACP respondedModel) keep today's contract.
    expect(decide([name], () => passBody({ model: 'acp:claude/opus', respondedModel: null })))
      .toEqual({ ok: true, reviewResult: `${STD_DIR}/${name}` });
    expect(decide([name], () => passBody({ model: 'acp:claude/opus', respondedProvider: 'acp:claude',
      respondedModel: 'claude-opus-4-5', invalid: false, requestedEngine: 'claude', respondedEngine: 'claude' })))
      .toEqual({ ok: true, reviewResult: `${STD_DIR}/${name}` });
  });

  test('refuses a historical completed Claude to GLM fallback even without an invalid flag', () => {
    const name = `pr-${PR}-${HEAD.slice(0, 12)}.json`;
    const legacy = { model: 'openrouter/z-ai/glm-5.3', respondedModel: 'z-ai/glm-5.3',
      reviewRoute: 'api', fallbackAttempted: true,
      claudeFallbackGlm: { model: 'openrouter/z-ai/glm-5.3', glmReviewed: true } };
    expect(decide([name], () => passBody(legacy)))
      .toEqual({ ok: false, reason: 'review-invalid-legacy-claude-glm-fallback' });
    expect(decide([name], () => passBody({ ...legacy, invalid: false })))
      .toEqual({ ok: false, reason: 'review-invalid-legacy-claude-glm-fallback' });
    expect(decide([name], () => passBody({ claudeFallbackGlm: { glmReviewed: false } })))
      .toEqual({ ok: true, reviewResult: `${STD_DIR}/${name}` });
  });

  test('ignores head prefixes shorter than 10, longer than 40 and other PRs', () => {
    expect(decide([
      `card-${PR}-${HEAD.slice(0, 9)}.json`,
      `card-${PR}-${HEAD}a.json`,
      `card-${PR + 1}-${HEAD.slice(0, 10)}.json`,
    ], () => passBody())).toEqual({ ok: false, reason: 'review-missing' });
  });

  test('rejects the landing when any same-head review failed, and accepts when all passed', () => {
    const passing = `card-A-${PR}-${HEAD.slice(0, 10)}.json`;
    const later = `card-B-${PR}-${HEAD.slice(0, 12)}.json`;
    const failBody = JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'fail', mustFix: [] });
    expect(decide([passing, later], (name) => (name === later ? failBody : passBody())))
      .toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(decide([passing, later], (name) => (name === later ? passBody({ verdict: 'warn' }) : passBody())))
      .toEqual({ ok: true, reviewResult: `${STD_DIR}/${later}` });
  });

  test('holds every same-head review to the head, PR and provider contract', () => {
    const first = `card-A-${PR}-${HEAD.slice(0, 10)}.json`;
    const second = `card-B-${PR}-${HEAD.slice(0, 12)}.json`;
    expect(decide([first, second], (name) => (name === second ? passBody({ headCommit: 'f'.repeat(40) }) : passBody())))
      .toEqual({ ok: false, reason: 'review-head-mismatch' });
    expect(decide([first, second], (name) => (name === second ? passBody({ pr: PR + 1 }) : passBody())))
      .toEqual({ ok: false, reason: 'review-pr-mismatch' });
    expect(decide([first, second], (name) => (name === second
      ? JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'fail', mustFix: [], model: 'acp:claude', reviewRoute: 'acp' })
      : passBody())))
      .toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(decide([first, second], (name) => (name === second ? passBody({ model: 'acp:claude', reviewRoute: 'acp' }) : passBody())))
      .toEqual({ ok: true, reviewResult: `${STD_DIR}/${second}` });
  });
});

describe('virtual rebase evidence (verifyOverlapEvidenceVirtualRebase)', () => {
  const selectedName = `card-${PR}-${HEAD.slice(0, 12)}.json`;
  const selectedPath = `${STD_DIR}/${selectedName}`;
  const evidence = (body: Record<string, unknown>) => JSON.stringify({
    pr: PR, head: HEAD, gate: { head: HEAD, baseCommit: GATE_BASE, passed: true }, reviewResult: selectedPath, ...body,
  });
  const verifyVirtual = (options: { evidence?: Record<string, unknown>; review?: string; world?: GitWorld; baseTip?: string } = {}) =>
    verifyOverlapEvidenceVirtualRebase({
      evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo',
      run: gitFor(options.world),
      readFile: (path) => path === '/evidence.json' ? evidence(options.evidence ?? {}) : (options.review ?? review(HEAD)),
      reviewResultsDir: STD_DIR, listDir: () => [selectedName], reviewMtime: () => 1, reviewRealPath: (path) => path,
      overlappingLandings: [],
    }, options.baseTip ?? BASE_TIP);

  test('enforces the evidence PR and head identity before any git work', () => {
    expect(verifyVirtual({ baseTip: 'not-a-sha' })).toEqual({ ok: false, reason: 'virtual-rebase-invalid-sha' });
    expect(verifyVirtual({ evidence: { pr: PR + 1 } })).toEqual({ ok: false, reason: 'evidence-pr-mismatch' });
    expect(verifyVirtual({ evidence: { head: 'f'.repeat(40) } })).toEqual({ ok: false, reason: 'evidence-head-mismatch' });
    expect(verifyVirtual({ evidence: { gate: undefined } })).toEqual({ ok: false, reason: 'gate-missing' });
    expect(verifyVirtual({ evidence: { gate: { head: HEAD, baseCommit: GATE_BASE, passed: false } } }))
      .toEqual({ ok: false, reason: 'gate-not-passed' });
    expect(verifyVirtual({ evidence: { gate: { head: 'f'.repeat(40), baseCommit: GATE_BASE, passed: true } } }))
      .toEqual({ ok: false, reason: 'gate-head-mismatch' });
    expect(verifyVirtual({ evidence: { gate: { head: HEAD, baseCommit: 'short', passed: true } } }))
      .toEqual({ ok: false, reason: 'gate-base-unmeasured' });
  });

  test('holds the reused review to the same head-prefix, content and provider contract', () => {
    expect(verifyVirtual({ evidence: { reviewResult: `${STD_DIR}/card-${PR}-${HEAD.slice(0, 9)}.json` } }))
      .toEqual({ ok: false, reason: 'review-path-not-for-this-pr-head', baseTip: BASE_TIP });
    expect(verifyVirtual({ review: review('f'.repeat(40)) })).toEqual({ ok: false, reason: 'review-head-mismatch', baseTip: BASE_TIP });
    expect(verifyVirtual({ review: review(HEAD, PR + 1) })).toEqual({ ok: false, reason: 'review-pr-mismatch', baseTip: BASE_TIP });
    expect(verifyVirtual({ review: JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'fail', mustFix: ['ACP finding'], model: 'acp:claude', reviewRoute: 'acp' }) }))
      .toEqual({ ok: false, reason: 'review-verdict-fail', baseTip: BASE_TIP });
    expect(verifyVirtual({ review: JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'pass', mustFix: [], model: 'acp:claude', reviewRoute: 'acp' }) }))
      .not.toEqual({ ok: false, reason: 'review-forbidden-acp-claude', baseTip: BASE_TIP });
  });

  test('refuses a base tip that advanced again or a stale local tracking ref', () => {
    expect(verifyVirtual({ world: { lsRemote: 'd'.repeat(40) } }))
      .toEqual({ ok: false, reason: 'virtual-rebase-base-advanced' });
    expect(verifyVirtual({ world: { localRef: 'd'.repeat(40) } }))
      .toEqual({ ok: false, reason: 'virtual-rebase-base-stale-or-unmeasured' });
  });
});
