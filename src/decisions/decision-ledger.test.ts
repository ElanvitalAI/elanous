import type { AskUserQuestionRequest } from '../ask-user-question/types.js';
import { createPendingQuestion, readPendingQuestionAnswer, writePendingQuestion, writePendingQuestionAnswer } from '../ask-user-question/pending-questions.js';
import { debug } from '../debug/log.js';
import { setDefaultTimeout, test, expect, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, realpathSync, chmodSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createVersionResolver } from '../directives/version-at.js';
import { DecisionLedger, importDecisionMarkdown, type RaiseInput } from './decision-ledger.js';
import { resolveSeat } from '../seat-address/seat-address.js';
import { formatDecisionDetail } from '../cli/decisions-cli.js';
import { renderCardText } from './decision-cards.js';

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

const root = () => mkdtempSync(join(tmpdir(), 'decisions-test-'));
const base: RaiseInput = { title: 'Publish?', category: 'publish', scqa: { s: 'Draft ready.', c: 'Publishing is irreversible.' },
  options: [{ key: 'a', label: 'Publish', consequence: 'Public' }, { key: 'b', label: 'Hold', consequence: 'Delayed' }],
  recommendation: { option: 'b', why: 'Review first' }, raisedBy: { agent: 'codex', track: 'S' } };
const versions = (at: string) => at < '2026-10-01' ? { released: '0.2.4', dev: '0.2.5-dev.0', codename: '지니의 소원' } : { released: '0.2.5', dev: '0.2.6-dev.0', codename: '내 일에 맞게' };
const ledger = (stateDir = root()) => new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions });

test('cross-check fields round-trip while an old raised line stays unchanged and renders', () => {
  const store = ledger();
  const checked = store.raise({ ...base, crossCheck: [{ seat: 'TC', at: '2026-10-01T00:00:00Z', note: '키 경로 영향 없음' }], alternative: 'a', dissent: 'UX: 화면 문구 미정' });
  expect(store.show(checked.id)).toMatchObject({ crossCheck: [{ seat: 'TC', at: '2026-10-01T00:00:00.000Z', note: '키 경로 영향 없음' }], alternative: 'a', dissent: 'UX: 화면 문구 미정' });
  const old = store.raise(base);
  const line = readFileSync(store.path, 'utf8').trim().split('\n').at(-1)!;
  const oldEvent = JSON.parse(line);
  for (const key of ['crossCheck', 'crossCheckSkipped', 'alternative', 'dissent']) expect(oldEvent.entry).not.toHaveProperty(key);
  expect(store.show(old.id)).toEqual(oldEvent.entry);
  expect(renderCardText(store.show(old.id))).toContain('교차 확인 없음(미기재)');
  store.decide(old.id, 'a', { kind: 'human' });
  expect(readFileSync(store.path, 'utf8').split('\n')[1]).toBe(line);
  expect(() => store.raise({ ...base, alternative: 'b' })).toThrow('alternative must differ');
  expect(() => store.raise({ ...base, alternative: 'z' })).toThrow('alternative option not found');
  expect(() => store.raise({ ...base, crossCheck: [{ seat: 'XX', at: '2026-10-01T00:00:00Z', note: '확인' }] })).toThrow('invalid cross-check seat');
});

test('raised-crosscheck observation records seats and skipped reason without the memo', () => {
  const store = ledger();
  const logs: unknown[][] = [];
  const spy = spyOn(debug, 'log').mockImplementation(((...args: unknown[]) => { logs.push(args); }) as typeof debug.log);
  try {
    const checked = store.raise({ ...base, crossCheck: [{ seat: 'TC', at: '2026-10-01T00:00:00Z', note: 'private review' }] });
    const skipped = store.raise({ ...base, crossCheckSkipped: '자리 루프' });
    expect(logs.filter(row => row[0] === 'decisions' && row[1] === 'raised-crosscheck')).toEqual([
      ['decisions', 'raised-crosscheck', { id: checked.id, seats: 1, skipped: null }],
      ['decisions', 'raised-crosscheck', { id: skipped.id, seats: 0, skipped: '자리 루프' }],
    ]);
    expect(JSON.stringify(logs)).not.toContain('private review');
  } finally { spy.mockRestore(); }
});

test('raiseOnce reuses an existing same-ref decision without resolving version metadata', () => {
  const stateDir = root();
  const ref = 'graph-growth:version-resolution-race';
  const competing = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions });
  const existing = competing.raiseOnce({ ...base, refs: [ref] }, ref);
  const racing = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: () => {
    throw new Error('version metadata should not be resolved for an existing ref');
  } });

  expect(racing.raiseOnce({ ...base, refs: [ref] }, ref)).toEqual(existing);
  expect(competing.list({ status: 'all' })).toHaveLength(1);
  expect(readFileSync(competing.path, 'utf8').trim().split('\n')).toHaveLength(1);
});
test('slow default resolver preparation does not block a competing raise or reorder ledger timestamps', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'decision-lock-competition-'));
  const repoRoot = join(rootDir, 'repo');
  const fakeBin = join(rootDir, 'bin');
  const stateDir = join(rootDir, 'state');
  const marker = join(rootDir, 'resolver-show-started');
  mkdirSync(repoRoot); mkdirSync(fakeBin); mkdirSync(stateDir);
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  const git = (args: string[], env?: NodeJS.ProcessEnv) => {
    const result = spawnSync(realGit, args, { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, ...env } });
    if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
    return result.stdout;
  };
  git(['init', '--quiet']);
  writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.2.9' }));
  git(['add', 'package.json']);
  git(['-c', 'user.name=NT-2', '-c', 'user.email=nt2@example.invalid', 'commit', '--quiet', '-m', 'fixture']);
  git(['update-ref', '--create-reflog', 'refs/remotes/origin/main', 'HEAD']);
  const shim = join(fakeBin, 'git');
  writeFileSync(shim, '#!/bin/sh\nif [ "$1" = "show" ] && [ ! -e "$NT2_GIT_SHOW_MARKER" ]; then : > "$NT2_GIT_SHOW_MARKER"; sleep 6; fi\nexec "$NT2_REAL_GIT" "$@"\n');
  chmodSync(shim, 0o755);

  const moduleUrl = new URL('./decision-ledger.ts', import.meta.url).href;
  const input = { title: 'slow resolver', category: 'other', scqa: { s: 'fixture', c: 'fixture' },
    options: [{ key: 'a', label: 'A', consequence: 'A' }, { key: 'b', label: 'B', consequence: 'B' }],
    recommendation: { option: 'a', why: 'fixture' }, raisedBy: { agent: 'NT-2' } };
  const slowSource = `import { DecisionLedger } from ${JSON.stringify(moduleUrl)}; const ledger = new DecisionLedger({stateDir: process.env.NT2_STATE_DIR, repoRoot: process.env.NT2_REPO_ROOT}); ledger.raise(${JSON.stringify(input)}); console.log('slow raise complete');`;
  const fastSource = `import { DecisionLedger } from ${JSON.stringify(moduleUrl)}; const ledger = new DecisionLedger({stateDir: process.env.NT2_STATE_DIR, resolveVersion: () => ({released:'0.2.9',dev:'0.2.9',codename:null})}); ledger.raise({...${JSON.stringify(input)}, title:'fast competing raise'}); console.log('fast raise complete');`;
  const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}`, NT2_REAL_GIT: realGit,
    NT2_GIT_SHOW_MARKER: marker, NT2_STATE_DIR: stateDir, NT2_REPO_ROOT: repoRoot };
  const slow = spawn(process.execPath, ['-e', slowSource], { cwd: process.cwd(), env, detached: process.platform !== 'win32' });
  let slowExited = false;
  slow.once('exit', () => { slowExited = true; });
  try {
    const markerDeadline = Date.now() + 10_000;
    while (!existsSync(marker) && !slowExited && Date.now() < markerDeadline) await Bun.sleep(20);
    expect(existsSync(marker)).toBe(true);
    const fast = spawnSync(process.execPath, ['-e', fastSource], { cwd: process.cwd(), env,
      encoding: 'utf8', timeout: 3_000 });
    expect(fast.status).toBe(0);
    expect(fast.stdout).toContain('fast raise complete');
    expect(slowExited).toBe(false);
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.3.0' }));
    git(['add', 'package.json']);
    git(['-c', 'user.name=NT-2', '-c', 'user.email=nt2@example.invalid', 'commit', '--quiet', '-m', 'release snapshot moved during resolver preparation']);
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    await new Promise<void>((resolveExit, reject) => {
      const timeout = setTimeout(() => reject(new Error('slow resolver child did not finish')), 10_000);
      slow.once('exit', (code) => { clearTimeout(timeout); code === 0 ? resolveExit() : reject(new Error(`slow raise exited ${code}`)); });
    });
    const store = new DecisionLedger({ stateDir, resolveVersion: versions });
    const entries = store.list({ status: 'all' });
    const fastEntry = entries.find(entry => entry.title === 'fast competing raise');
    const slowEntry = entries.find(entry => entry.title === 'slow resolver');
    expect(fastEntry).toBeDefined();
    expect(slowEntry).toBeDefined();
    expect(fastEntry!.id).not.toBe(slowEntry!.id);
    expect(Date.parse(fastEntry!.raisedAt!)).toBeLessThanOrEqual(Date.parse(slowEntry!.raisedAt!));
    expect(slowEntry!.version?.dev).toBe('0.3.0');
    const appendOrder = readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { type: string; entry?: { title: string } })
      .filter(event => event.type === 'raised').map(event => event.entry!.title);
    expect(appendOrder).toEqual(['fast competing raise', 'slow resolver']);
  } finally {
    if (!slowExited && slow.pid) {
      try { process.kill(process.platform === 'win32' ? slow.pid : -slow.pid, 'SIGTERM'); } catch { /* the child may have exited */ }
    }
    rmSync(rootDir, { recursive: true, force: true });
  }
});
test('raise rejects an unreadable repository ref snapshot before taking the ledger lock', () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'decision-unreadable-ref-'));
  const store = new DecisionLedger({ stateDir: root(), repoRoot });
  expect(() => store.raise(base)).toThrow('unable to read origin/main');
  expect(existsSync(store.path)).toBe(false);
});
test('raise permits isolated callers with no implicit repository context', () => {
  const stateDir = root();
  const cwd = mkdtempSync(join(tmpdir(), 'decision-no-repo-context-'));
  const previousCwd = process.cwd();
  try {
    process.chdir(cwd);
    const raised = new DecisionLedger({ stateDir }).raise(base);
    expect(raised.version?.dev).toBeNull();
    expect(existsSync(join(stateDir, 'decisions', 'decisions.jsonl'))).toBe(true);
  } finally {
    process.chdir(previousCwd);
    rmSync(cwd, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});
test('raise rejects a malformed origin/main ref before taking the ledger lock', () => {
  const stateDir = root();
  const repoRoot = join(stateDir, 'repo');
  mkdirSync(repoRoot);
  const init = spawnSync('git', ['init', '-q'], { cwd: repoRoot, encoding: 'utf8' });
  if (init.status !== 0) throw new Error(init.stderr);
  const refPath = join(repoRoot, '.git', 'refs', 'remotes', 'origin', 'main');
  mkdirSync(join(repoRoot, '.git', 'refs', 'remotes', 'origin'), { recursive: true });
  writeFileSync(refPath, 'not-a-valid-object-id\n');
  const store = new DecisionLedger({ stateDir, repoRoot });
  expect(() => store.raise(base)).toThrow('unable to read origin/main');
  expect(existsSync(store.path)).toBe(false);
});
test('origin/main lookup ignores nested refs that only share its prefix', () => {
  const stateDir = root();
  const repoRoot = join(stateDir, 'repo');
  mkdirSync(repoRoot);
  const git = (args: string[]) => {
    const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
  };
  git(['init', '-q']);
  git(['config', 'user.name', 'NT-2']);
  git(['config', 'user.email', 'nt2@example.invalid']);
  writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.3.0' }));
  git(['add', 'package.json']);
  git(['commit', '--quiet', '-m', 'nested remote ref fixture']);
  git(['update-ref', 'refs/remotes/origin/main/child', 'HEAD']);
  const store = new DecisionLedger({ stateDir, repoRoot, releaseRoot: join(stateDir, 'release') });
  expect(store.raise(base).version?.dev).toBeNull();
});
test('raiseOnce atomically reuses the same growth source even after a human decision', () => {
  const store = ledger();
  const ref = 'graph-growth:same-proposal';
  const first = store.raiseOnce({ ...base, refs: [ref] }, ref);
  expect(store.raiseOnce({ ...base, refs: [ref] }, ref).id).toBe(first.id);
  store.decide(first.id, 'a', { kind: 'human' });
  expect(store.raiseOnce({ ...base, refs: [ref] }, ref).id).toBe(first.id);
  expect(store.list({ status: 'all' })).toHaveLength(1);
  expect(readFileSync(store.path, 'utf8').trim().split('\n')).toHaveLength(2);
  expect(() => store.raiseOnce(base, ref)).toThrow('decision source reference required');
});

test('raise, open listing, human decision, chronological versions and append-only events', () => {
  const store = ledger();
  const raised = store.raise({ ...base, raisedAt: '2026-09-30T02:00:00Z' });
  expect(raised.id).toBe('D-20260930-01');
  expect(store.list()).toHaveLength(1);
  const decided = store.decide(raised.id, 'a', { kind: 'human' });
  expect(store.list()).toHaveLength(0);
  expect(decided.decidedAt).toBe('2026-10-01T01:00:00.000Z');
  expect(decided.decidedBy).toEqual({ kind: 'human' });
  expect(decided.versionAtDecision?.dev).toBe('0.2.6-dev.0');
  expect(store.list({ status: 'decided', version: '지니의 소원', decidedBy: 'human' })).toHaveLength(1);
  expect(store.list({ status: 'all', version: '0.2.6' })).toHaveLength(1);
  expect(store.list({ status: 'all', category: 'money' })).toHaveLength(0);
  expect(store.list({ status: 'all', since: '2026-10-01' })).toHaveLength(0);
  expect(readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { type: string }).map(e => e.type)).toEqual(['raised', 'decided']);
  expect(() => store.withdraw(raised.id, 'late')).toThrow('already closed');
});

test('resume target persists, rejects path-like question IDs, and leaves legacy entries readable', () => {
  const store = ledger();
  const legacy = store.raise(base);
  const legacyLine = readFileSync(store.path, 'utf8').trim();
  expect(JSON.parse(legacyLine).entry).not.toHaveProperty('resume');
  const raised = store.raise({ ...base, resume: { questionId: 'auq:mk8f00:abc12', runId: 'run-1' } });
  expect(raised.resume).toEqual({ questionId: 'auq:mk8f00:abc12', runId: 'run-1' });
  expect(store.raise({ ...base, resume: { questionId: 'execution:run-1:00000000-0000-4000-8000-000000000001', runId: 'run-1' } }).resume?.runId).toBe('run-1');
  expect(store.show(raised.id).resume).toEqual(raised.resume);
  expect(store.show(legacy.id).resume).toBeUndefined();
  const reopened = ledger(join(store.path, '..', '..'));
  expect(reopened.show(legacy.id).resume).toBeUndefined();
  expect(reopened.show(raised.id).resume).toEqual(raised.resume);
  const withoutRun = store.raise({ ...base, resume: { questionId: 'auq:abc:xyz09' } });
  expect(reopened.show(withoutRun.id).resume).toEqual({ questionId: 'auq:abc:xyz09' });
  for (const questionId of ['../escape', 'auq:../escape:abc12', 'auq:abc/def:abc12', 'auq:abc\\def:abc12', 'auq:abc:def12/..', 'auq:abc:xyz0!', 'auq:abc:xyz09\n', '']) {
    expect(() => store.raise({ ...base, resume: { questionId } })).toThrow('invalid resume questionId');
  }
  expect(store.list({ status: 'all' })).toHaveLength(4);
  expect(readFileSync(store.path, 'utf8').trim().split('\n')).toHaveLength(4);
});

test('AUTO requires delegation; invalid SCQA, one option and skipped recommendation require rejection', () => {
  const store = ledger();
  const entry = store.raise(base);
  expect(() => store.decide(entry.id, 'a', { kind: 'auto', agent: 'codex', delegation: '' })).toThrow('delegation');
  expect(() => store.decide(entry.id, 'x', { kind: 'human' })).toThrow('option not found');
  const auto = store.decide(entry.id, 'b', { kind: 'auto', agent: 'codex', delegation: '대표 S 위임' });
  expect(auto.decidedBy).toEqual({ kind: 'auto', agent: 'codex', delegation: '대표 S 위임' });
  expect(() => store.raise({ ...base, scqa: { ...base.scqa, s: 'x'.repeat(241) } })).toThrow('SCQA s');
  expect(() => store.raise({ ...base, scqa: { ...base.scqa, q: base.scqa.c } })).toThrow('repeats C');
  expect(() => store.raise({ ...base, options: base.options.slice(0, 1) })).toThrow('two options');
  expect(() => store.raise({ ...base, options: [] })).toThrow('two options');
  expect(() => store.raise({ ...base, recommendation: { skipped: true, reason: ' ' } })).toThrow('skip reason');
  expect(store.list({ status: 'all' })).toHaveLength(1);
});

test('a decision without an explicit actor cannot be recorded or shown as human', () => {
  const store = ledger();
  const entry = store.raise(base);
  const callWithoutActor = store.decide.bind(store) as (id: string, choice: string) => unknown;
  expect(() => callWithoutActor(entry.id, 'a')).toThrow('decidedBy is required');
  expect(store.show(entry.id).status).toBe('open');
  expect(readFileSync(store.path, 'utf8').trim().split('\n')).toHaveLength(1);
  expect(formatDecisionDetail({ ...entry, status: 'decided', decidedBy: undefined })).toContain('주체 미상');
  expect(store.decide(entry.id, 'a', { kind: 'human' }).decidedBy).toEqual({ kind: 'human' });
});

test('invalid UTC calendar dates never reach the ledger or version resolver', () => {
  const calls: string[] = [];
  const stateDir = root();
  const store = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: at => {
    calls.push(at);
    return versions(at);
  } });
  for (const invalid of ['2026-02-29T02:00:00Z', '2026-04-31T02:00:00Z', '2026-13-01T02:00:00Z', '2026-09-30T24:00:00Z']) {
    expect(() => store.raise({ ...base, raisedAt: invalid })).toThrow('UTC timestamp required');
  }
  expect(calls).toEqual([]);
  const entry = store.raise({ ...base, raisedAt: '2024-02-29T02:00:00.123Z' });
  expect(entry.raisedAt).toBe('2024-02-29T02:00:00.123Z');
  for (const invalid of ['2026-02-29T02:00:00Z', '2026-04-31T02:00:00Z', '2026-09-30T24:00:00Z']) {
    expect(() => store.decide(entry.id, 'a', { kind: 'human' }, undefined, invalid)).toThrow('UTC timestamp required');
  }
  expect(calls).toEqual(['2024-02-29T02:00:00.123Z']);
  expect(store.show(entry.id).status).toBe('open');
  expect(readFileSync(store.path, 'utf8').trim().split('\n')).toHaveLength(1);
});

test('secrets redacted before storage and withdrawal retains history', () => {
  const store = ledger();
  const item = store.raise({ ...base, title: 'Token sk-test-1234567890123456789012345678' });
  expect(readFileSync(store.path, 'utf8')).not.toContain('sk-test-1234567890123456789012345678');
  const closed = store.withdraw(item.id, 'No longer needed');
  expect(closed.history.map(h => h.type)).toEqual(['raised', 'withdrawn']);
  expect(store.list({ status: 'all' })[0]?.status).toBe('withdrawn');
});

test('version filter uses actual release ledger and origin/main git snapshot via directive resolver', () => {
  const stateDir = root();
  const repoRoot = join(stateDir, 'repo'); mkdirSync(repoRoot);
  const releaseRoot = join(stateDir, 'release'); mkdirSync(join(releaseRoot, '0.2.4'), { recursive: true });
  writeFileSync(join(releaseRoot, '0.2.4', 'release.json'), JSON.stringify({ version: '0.2.4', publishedAt: '2026-09-29T00:00:00Z' }));
  const git = (args: string[], date?: string) => {
    const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    if (result.status !== 0) throw new Error(result.stderr);
  };
  git(['init', '-q']); git(['config', 'user.name', 'Test']); git(['config', 'user.email', 'test@example.com']);
  writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.2.5-dev.0' }));
  git(['add', 'package.json']); git(['commit', '-qm', 'first'], '2026-09-28T00:00:00Z');
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD'], '2026-09-30T00:00:00Z');
  const store = new DecisionLedger({ stateDir, releaseRoot, repoRoot, codenames: { '0.2.5': '지니의 소원' }, now: () => new Date('2026-09-30T01:00:00Z') });
  const expected = createVersionResolver({ releaseRoot, repoRoot, codenames: { '0.2.5': '지니의 소원' } })('2026-09-30T01:00:00.000Z');
  expect(store.raise(base).version).toEqual(expected);
  expect(store.list({ version: '지니의 소원' })).toHaveLength(1);
  expect(store.list({ version: '0.2.4' })).toHaveLength(1);
  expect(store.list({ version: '0.2.6' })).toHaveLength(0);
});

test('two separate processes raise concurrently without ID collision', () => {
  const stateDir = root();
  const repoRoot = join(stateDir, 'repo');
  mkdirSync(repoRoot);
  const init = spawnSync('git', ['init', '-q'], { cwd: repoRoot, encoding: 'utf8' });
  if (init.status !== 0) throw new Error(init.stderr);
  const modulePath = join(process.cwd(), 'src/decisions/decision-ledger.ts');
  const code = `import { DecisionLedger } from ${JSON.stringify(modulePath)}; new DecisionLedger({stateDir: ${JSON.stringify(stateDir)}, releaseRoot: '/nonexistent', repoRoot: ${JSON.stringify(repoRoot)}}).raise(${JSON.stringify(base)});`;
  const children = [Bun.spawn(['bun', '-e', code], { stdout: 'pipe', stderr: 'pipe' }), Bun.spawn(['bun', '-e', code], { stdout: 'pipe', stderr: 'pipe' })];
  return Promise.all(children.map(c => c.exited)).then(codes => {
    expect(codes).toEqual([0, 0]);
    const ids = new DecisionLedger({ stateDir, releaseRoot: '/nonexistent', repoRoot }).list().map(e => e.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});

test('historical Markdown imports recorded D/E decisions with unknown alternatives; C4 retains unknown decision time', () => {
  const store = ledger();
  const result = importDecisionMarkdown(store, 'docs/DECISIONS-for-ceo-pending-2026-09-30.md');
  expect(result.imported).toEqual(['A1', 'A2', 'B1', 'B2', 'B3', 'B4', 'B5', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'D1', 'D2', 'D3', 'D4', 'D5', 'E1', 'E2', 'E3', 'E4']);
  expect(result.unread).toEqual([]);
  expect(result.incomplete).toHaveLength(19);
  const entries = store.list({ status: 'all' });
  expect(entries).toHaveLength(23);
  expect(entries.filter(e => e.status === 'open')).toHaveLength(13);
  expect(entries.filter(e => e.status === 'decided')).toHaveLength(10);
  expect(entries.filter(e => e.options.length === 0)).toHaveLength(19);
  expect(entries.every(e => e.raisedAt === undefined && e.version === undefined && e.importedAt === '2026-10-01T01:00:00.000Z')).toBe(true);
  expect(entries.every(e => e.raisedBy.agent === 'unknown')).toBe(true);
  expect(entries.filter(e => e.decidedBy?.kind === 'auto').every(e => e.decidedBy?.kind === 'auto' && e.decidedBy.agent === 'unknown')).toBe(true);
  expect(formatDecisionDetail(entries[0]!)).toContain('올림: 시각 미상');
  expect(formatDecisionDetail(entries[0]!)).toContain('가져옴:');
  for (const code of ['A1', 'A2', 'B2', 'B3', 'B4', 'B5', 'C3', 'C5', 'C6', 'C7']) {
    const item = entries.find(e => e.refs?.some(r => r.endsWith(`#${code}`)))!;
    expect(item.status).toBe('open');
    expect(item.options).toEqual([]);
  }
  expect(entries.filter(e => e.decidedBy?.kind === 'auto')).toHaveLength(5);
  expect(entries.filter(e => e.decidedBy?.kind === 'human')).toHaveLength(0);
  expect(entries.filter(e => e.decidedBy?.kind === 'imported')).toHaveLength(5);
  for (const code of ['D1', 'D2', 'D3', 'D4', 'D5', 'E1', 'E2', 'E3', 'E4']) {
    const item = entries.find(e => e.refs?.some(r => r.endsWith(`#${code}`)))!;
    expect(item.options).toEqual([]);
    expect(item.choice).toBeUndefined();
    expect(formatDecisionDetail(item)).toContain('선택 키 미상');
    expect(formatDecisionDetail(item)).toContain('원문에 선택지 없음');
    expect(item.decidedAt).toBeUndefined();
    expect(item.versionAtDecision).toBeUndefined();
  }
  const c4 = entries.find(e => e.refs?.some(r => r.endsWith('#C4')))!;
  expect(c4.choice).toBe('b');
  expect(entries.find(e => e.refs?.some(r => r.endsWith('#A1')))?.recommendation).toMatchObject({ skipped: true });
  expect(entries.find(e => e.refs?.some(r => r.endsWith('#D3')))?.decidedBy).toMatchObject({ kind: 'auto', delegation: '대표 09-30 01:4x 결정사항 S 에게' });
  expect(c4.decidedBy).toEqual({ kind: 'imported', source: 'markdown C4' });
  expect(c4.decidedAt).toBeUndefined();
  expect(c4.versionAtDecision).toBeUndefined();
  expect(c4.history[1]?.at).toBeUndefined();
  expect(formatDecisionDetail(c4)).toContain('결정: 시각 미상');
  expect(readFileSync(store.path, 'utf8').trim().split('\n')).toHaveLength(33);
  const c4Events = readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { type: string; id?: string; at?: string; by?: unknown; choice?: string; note?: string; chainPrev?: string; chainSha?: string });
  const [c4Row] = c4Events.filter(event => event.id === c4.id);
  const { chainPrev: c4Prev, chainSha: c4Sha, ...c4Event } = c4Row!; // DECISION-LEDGER-HUMAN-AUTH — appendBatch가 모든 행에 chainPrev/chainSha를 싣는다
  expect(c4Event).toEqual({ type: 'decided', id: c4.id, by: { kind: 'imported', source: 'markdown C4' }, choice: 'b', note: c4.note });
  expect(c4Prev).toMatch(/^(?:[0-9a-f]{64}|GENESIS)$/);
  expect(c4Sha).toMatch(/^[0-9a-f]{64}$/);
  const rerun = importDecisionMarkdown(store, 'docs/DECISIONS-for-ceo-pending-2026-09-30.md');
  expect(rerun.existing).toEqual(result.imported);
  expect(rerun.unread).toEqual(result.unread);
  expect(rerun.incomplete).toHaveLength(19);
});

test('two importers race on the same historical source and only one records it', async () => {
  const stateDir = root();
  const modulePath = join(process.cwd(), 'src/decisions/decision-ledger.ts');
  const code = `import { DecisionLedger, importDecisionMarkdown } from ${JSON.stringify(modulePath)}; const store = new DecisionLedger({stateDir: ${JSON.stringify(stateDir)}, releaseRoot: '/nonexistent', repoRoot: '/nonexistent'}); console.log(JSON.stringify(importDecisionMarkdown(store, 'docs/DECISIONS-for-ceo-pending-2026-09-30.md')));`;
  const children = [Bun.spawn(['bun', '-e', code], { stdout: 'pipe', stderr: 'pipe' }), Bun.spawn(['bun', '-e', code], { stdout: 'pipe', stderr: 'pipe' })];
  const results = await Promise.all(children.map(async child => ({ status: await child.exited, text: await new Response(child.stdout).text() })));
  expect(results.map(r => r.status)).toEqual([0, 0]);
  expect(new DecisionLedger({ stateDir }).list({ status: 'all' })).toHaveLength(23);
  expect(results.flatMap(r => JSON.parse(r.text.trim()).unread)).toEqual([]);
  expect(results.reduce((sum, r) => sum + JSON.parse(r.text.trim()).imported.length, 0)).toBe(23);
});

test('historical pending with unknown options cannot be decided through ordinary CLI/API choice', () => {
  const store = ledger();
  const pending = store.importPending({ ...base, options: [], recommendation: { skipped: true, reason: '원문에 권고 없음' }, refs: ['historical#pending'] });
  expect(pending.options).toEqual([]);
  expect(() => store.decide(pending.id, 'a', { kind: 'human' })).toThrow('option not found');
  expect(store.show(pending.id).status).toBe('open');
  store.addOptions(pending.id, base.options, 'codex');
  expect(store.decide(pending.id, 'b', { kind: 'human' }).choice).toBe('b');
  expect(store.show(pending.id).history.map(h => h.type)).toEqual(['raised', 'options-added', 'decided']);
  expect(() => store.addOptions(pending.id, base.options, 'codex')).toThrow('decision closed');
});

test('recorded import validates the choice before append; retry succeeds as one raised/decided pair', () => {
  const store = ledger();
  const input = { ...base, refs: ['historical#X1'] };
  expect(() => store.importRecorded(input, 'missing', { kind: 'human' }, 'source')).toThrow('option not found');
  expect(store.list({ status: 'all' })).toHaveLength(0);
  const entry = store.importRecorded(input, 'b', { kind: 'human' }, 'source');
  expect(entry.status).toBe('decided');
  expect(entry.decidedAt).toBeUndefined();
  expect(store.list({ status: 'all' })).toHaveLength(1);
  expect(readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line).type)).toEqual(['raised', 'decided']);
});

test('the same source imported by relative and absolute path is one set of decisions (must-fix #22166 r3)', () => {
  const store = ledger();
  const rel = 'docs/DECISIONS-for-ceo-pending-2026-09-30.md';
  const first = importDecisionMarkdown(store, rel);
  const count = store.list({ status: 'all' }).length;
  const second = importDecisionMarkdown(store, resolve(rel));
  expect(first.imported.length).toBeGreaterThan(0);
  expect(second.imported).toEqual([]);
  expect(store.list({ status: 'all' })).toHaveLength(count);
});

test('imported SCQA comes from the source text, never from the import itself (must-fix #22166 r3)', () => {
  const store = ledger();
  importDecisionMarkdown(store, 'docs/DECISIONS-for-ceo-pending-2026-09-30.md');
  const all = store.list({ status: 'all' });
  expect(all.length).toBeGreaterThan(0);
  for (const e of all) {
    expect(e.scqa.c).not.toContain('원문에서 가져옴');
    expect(e.scqa.a ?? '').not.toBe('원문에 결정 기록 있음');
  }
});

test('incomplete historical item is reported when its options differ from source, never silently skipped', () => {
  const store = ledger();
  store.raise({ ...base, refs: [`${realpathSync(resolve('docs/DECISIONS-for-ceo-pending-2026-09-30.md'))}#C4`] });
  const result = importDecisionMarkdown(store, 'docs/DECISIONS-for-ceo-pending-2026-09-30.md');
  expect(result.existing).not.toContain('C4');
  expect(result.unread).toContain('C4: previously imported options differ from source');
});

test('incomplete historical item with source options is resumed without inventing a decision time', () => {
  const store = ledger();
  const source = 'docs/DECISIONS-for-ceo-pending-2026-09-30.md';
  const probe = ledger();
  importDecisionMarkdown(probe, source);
  const sourceRef = `${realpathSync(resolve(source))}#C4`;
  const original = probe.list({ status: 'all' }).find(e => e.refs?.includes(sourceRef))!;
  const pending = store.raise({ ...base, options: original.options, refs: [sourceRef] });
  const result = importDecisionMarkdown(store, source);
  expect(result.existing).toContain('C4');
  expect(result.unread.some(row => row.startsWith('C4:'))).toBe(false);
  expect(store.show(pending.id).choice).toBe('b');
  expect(store.show(pending.id).decidedAt).toBeUndefined();
  expect(importDecisionMarkdown(store, source).existing).toContain('C4');
});

test('resume target writes the selected key and label for the waiting question once, with safe observation', () => {
  const stateDir = root();
  const calls: Parameters<typeof writePendingQuestionAnswer>[0][] = [];
  const store = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions,
    writeAnswer: (answer, deps) => { calls.push(answer); expect(deps?.root?.()).toBe(stateDir); } });
  const logs: unknown[][] = [];
  const spy = spyOn(debug, 'log').mockImplementation(((...args: unknown[]) => { logs.push(args); }) as typeof debug.log);
  try {
    writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'scope_choice', header: 'Scope', question: 'Choose.', options: [
      { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
    ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
    const raised = store.raise({ ...base, resume: { questionId: 'auq:q1:abcde', runId: 'run-x' } });
    expect(store.show(raised.id).resume).toEqual({ questionId: 'auq:q1:abcde', runId: 'run-x' });
    const decided = store.decide(raised.id, 'a', { kind: 'human' }, 'Private memo');
    expect(decided.status).toBe('decided');
    expect(calls).toEqual([{ id: 'auq:q1:abcde', result: { answers: { scope_choice: 'a) Publish' }, otherText: { scope_choice: 'Private memo' } } }]);
    expect(logs.filter(line => line[0] === 'hitl.card-bridge')).toEqual([['hitl.card-bridge', 'answered',
      { decisionId: raised.id, questionId: 'auq:q1:abcde', runId: 'run-x', via: 'human' }]]);
    expect(JSON.stringify(logs)).not.toContain('Private memo');
    expect(JSON.stringify(logs)).not.toContain('Publish');
  } finally { spy.mockRestore(); }
});

test('execution answer uses the option label required by the waiting harness run', () => {
  const stateDir = root();
  const id = 'execution:run-x:00000000-0000-4000-8000-000000000001';
  writePendingQuestion(createPendingQuestion(id, { runId: 'run-x', questions: [{ id: 'scope_choice', header: 'Scope', question: 'Choose.',
    options: [{ label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' }] }] }, undefined, {},
  { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  const store = ledger(stateDir);
  const entry = store.raise({ ...base, resume: { questionId: id, runId: 'run-x' } });
  expect(store.decideWithDelivery(entry.id, 'b', { kind: 'human' }).delivery).toEqual({ ok: true, questionId: id });
  expect(readPendingQuestionAnswer(id, { root: () => stateDir })).toEqual({ ok: true, answer: {
    id, result: { answers: { scope_choice: 'Hold' } },
  } });
});

test('a decision cannot deliver to another run or after the pending deadline', () => {
  const stateDir = root();
  const store = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions });
  const id = 'auq:abc:12345';
  const request: AskUserQuestionRequest = { runId: 'other-run', questions: [{ id: 'scope_choice', header: 'Scope', question: 'Choose.',
    options: [{ label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' }] }] };
  writePendingQuestion(createPendingQuestion(id, request, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2026-10-01T01:01:00.000Z' }), { root: () => stateDir });
  const entry = store.raise({ ...base, resume: { questionId: id, runId: 'my-run' } });
  expect(store.decideWithDelivery(entry.id, 'b', { kind: 'human' }).delivery).toMatchObject({ ok: false, reason: 'pending question run differs from decision' });
  expect(readPendingQuestionAnswer(id, { root: () => stateDir })).toEqual({ ok: true, answer: null });
  writePendingQuestion(createPendingQuestion(id, { ...request, runId: 'my-run' }, undefined, {},
    { surface: 'file', delivery: 'file', expiresAt: '2026-10-01T00:59:00.000Z' }), { root: () => stateDir });
  expect(() => store.retryAnswer(entry.id)).toThrow('answer delivery failed');
  expect(readPendingQuestionAnswer(id, { root: () => stateDir })).toEqual({ ok: true, answer: null });
});

test('default answer writer stores a resolver-readable answer under the pending question id', () => {
  const stateDir = root();
  const request: AskUserQuestionRequest = { questions: [{ id: 'scope_choice', header: 'Scope', question: 'Choose.',
    options: [{ label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' }] }] };
  writePendingQuestion(createPendingQuestion('auq:abc:12345', request, undefined, {},
    { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  const store = ledger(stateDir);
  const raised = store.raise({ ...base, resume: { questionId: 'auq:abc:12345' } });
  store.decide(raised.id, 'b', { kind: 'auto', agent: 'codex', delegation: 'owner' });
  expect(readPendingQuestionAnswer('auq:abc:12345', { root: () => stateDir })).toEqual({ ok: true, answer: {
    id: 'auq:abc:12345', result: { answers: { scope_choice: 'b) Hold' } },
  } });
});

test('missing pending target records a failure, never writes a fabricated answer key', () => {
  const stateDir = root();
  const calls: unknown[] = [];
  const store = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions,
    writeAnswer: answer => { calls.push(answer); } });
  const logs: unknown[][] = [];
  const spy = spyOn(debug, 'log').mockImplementation(((...args: unknown[]) => { logs.push(args); }) as typeof debug.log);
  try {
    const entry = store.raise({ ...base, resume: { questionId: 'auq:q1:abcde' } });
    expect(store.decide(entry.id, 'a', { kind: 'human' }).status).toBe('decided');
    expect(store.show(entry.id).status).toBe('decided');
    expect(calls).toEqual([]);
    expect(logs.filter(line => line[0] === 'hitl.card-bridge')).toEqual([['hitl.card-bridge', 'answer-write-failed',
      { decisionId: entry.id, questionId: 'auq:q1:abcde', reason: 'Error' }]]);
    expect(readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line).type)).toEqual(['raised', 'decided']);
    writePendingQuestion(createPendingQuestion('other-q', { questions: [{ id: 'actual_key', header: 'Scope', question: 'Choose.', options: [
      { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
    ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
    const second = store.raise({ ...base, resume: { questionId: 'auq:q1:abcde' } });
    expect(store.decide(second.id, 'b', { kind: 'human' }).status).toBe('decided');
    expect(calls).toEqual([]);
    writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'actual_key', header: 'Scope', question: 'Choose.', options: [
      { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
    ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
    expect(store.retryAnswer(second.id).choice).toBe('b');
    expect(calls).toEqual([{ id: 'auq:q1:abcde', result: { answers: { actual_key: 'b) Hold' } } }]);
    expect(readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line).type)).toEqual(['raised', 'decided', 'raised', 'decided']);
    expect(logs.filter(line => line[0] === 'hitl.card-bridge').map(line => line[1])).toEqual(['answer-write-failed', 'answer-write-failed', 'answered']);
  } finally { spy.mockRestore(); }
});

test('answer delivery rejects reordered, re-keyed and changed-label pending options before writing', () => {
  for (const { options, cardOptions } of [
    { options: [{ label: 'Hold', description: 'Later' }, { label: 'Publish', description: 'Now' }], cardOptions: base.options },
    { options: [{ label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' }], cardOptions: [base.options[1]!, base.options[0]!] },
    { options: [{ label: 'Hold', description: 'Now' }, { label: 'Hold', description: 'Later' }], cardOptions: base.options },
    { options: [{ label: 'Publish', description: 'Now' }, { label: 'Wait', description: 'Later' }], cardOptions: base.options },
  ]) {
    const stateDir = root();
    const calls: unknown[] = [];
    const store = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions,
      writeAnswer: answer => { calls.push(answer); } });
    const logs: unknown[][] = [];
    const spy = spyOn(debug, 'log').mockImplementation(((...args: unknown[]) => { logs.push(args); }) as typeof debug.log);
    try {
      writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'choice', header: 'Scope', question: 'Choose.', options }] },
        undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
      const entry = store.raise({ ...base, options: cardOptions, resume: { questionId: 'auq:q1:abcde' } });
      expect(store.decide(entry.id, 'a', { kind: 'human' }).status).toBe('decided');
      expect(store.show(entry.id).status).toBe('decided');
      expect(calls).toEqual([]);
      expect(readPendingQuestionAnswer('auq:q1:abcde', { root: () => stateDir })).toEqual({ ok: true, answer: null });
      expect(logs.filter(line => line[0] === 'hitl.card-bridge')).toEqual([['hitl.card-bridge', 'answer-write-failed',
        { decisionId: entry.id, questionId: 'auq:q1:abcde', reason: 'Error' }]]);
      writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'choice', header: 'Scope', question: 'Choose.',
        options: cardOptions.map(option => ({ label: option.label, description: option.consequence })),
      }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
      if (cardOptions[0]!.key !== 'a') {
        expect(() => store.retryAnswer(entry.id)).toThrow('answer delivery failed');
        expect(calls).toEqual([]);
      } else {
        store.retryAnswer(entry.id);
        expect(calls).toEqual([{ id: 'auq:q1:abcde', result: { answers: { choice: `a) ${cardOptions[0]!.label}` } } }]);
      }
    } finally { spy.mockRestore(); }
  }
});

test('no resume writes nothing; answer writer failure does not roll back decided event', () => {
  const stateDir = root();
  const calls: string[] = [];
  const store = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions,
    writeAnswer: answer => { calls.push(answer.id); throw new Error('disk unavailable'); } });
  const logs: unknown[][] = [];
  const spy = spyOn(debug, 'log').mockImplementation(((...args: unknown[]) => { logs.push(args); }) as typeof debug.log);
  try {
    store.decide(store.raise(base).id, 'a', { kind: 'human' });
    expect(calls).toEqual([]);
    writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'choice', header: 'Scope', question: 'Choose.', options: [
      { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
    ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
    const entry = store.raise({ ...base, resume: { questionId: 'auq:q1:abcde' } });
    expect(store.decide(entry.id, 'b', { kind: 'auto', agent: 'codex', delegation: 'owner' }).status).toBe('decided');
    expect(calls).toEqual(['auq:q1:abcde']);
    expect(() => store.retryAnswer(entry.id)).toThrow('answer delivery failed');
    expect(calls).toEqual(['auq:q1:abcde', 'auq:q1:abcde']);
    expect(store.show(entry.id).status).toBe('decided');
    expect(readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line).type)).toEqual(['raised', 'decided', 'raised', 'decided']);
    expect(logs.filter(line => line[0] === 'hitl.card-bridge')).toEqual(Array(2).fill(null).map(() => ['hitl.card-bridge', 'answer-write-failed',
      { decisionId: entry.id, questionId: 'auq:q1:abcde', reason: 'Error' }]));
  } finally { spy.mockRestore(); }
});

test('transient writer failure is visible, retry uses the durable original choice, actor and memo without another event', () => {
  const stateDir = root();
  let available = false;
  const calls: unknown[] = [];
  const store = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions,
    writeAnswer: (answer, deps) => { if (!available) throw new Error('disk unavailable'); calls.push(answer); writePendingQuestionAnswer(answer, deps); } });
  writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'choice', header: 'Scope', question: 'Choose.', options: [
    { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
  ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  const entry = store.raise({ ...base, resume: { questionId: 'auq:q1:abcde' } });
  expect(store.decide(entry.id, 'b', { kind: 'auto', agent: 'codex', delegation: 'owner' }, 'Use later').status).toBe('decided');
  expect(store.show(entry.id)).toMatchObject({ status: 'decided', choice: 'b', note: 'Use later', decidedBy: { kind: 'auto' } });
  available = true;
  expect(store.retryAnswer(entry.id).status).toBe('decided');
  expect(calls).toEqual([{ id: 'auq:q1:abcde', result: { answers: { choice: 'b) Hold' }, otherText: { choice: 'Use later' } } }]);
  expect(store.retryAnswer(entry.id).status).toBe('decided');
  expect(calls).toHaveLength(1);
  expect(readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line).type)).toEqual(['raised', 'decided']);
  expect(() => store.retryAnswer('missing')).toThrow('decision not found');
  expect(() => store.retryAnswer(store.raise(base).id)).toThrow('no recorded resume answer');
});

test('writer error cannot put the option label or memo text into failure observation', () => {
  const stateDir = root();
  const store = new DecisionLedger({ stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions,
    writeAnswer: () => { throw new Error('could not write Publish / Private memo'); } });
  const logs: unknown[][] = [];
  const spy = spyOn(debug, 'log').mockImplementation(((...args: unknown[]) => { logs.push(args); }) as typeof debug.log);
  try {
    writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'choice', header: 'Scope', question: 'Choose.', options: [
      { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
    ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
    const entry = store.raise({ ...base, resume: { questionId: 'auq:q1:abcde' } });
    expect(store.decide(entry.id, 'a', { kind: 'human' }, 'Private memo').status).toBe('decided');
    expect(store.show(entry.id).status).toBe('decided');
    expect(logs.filter(line => line[0] === 'hitl.card-bridge')).toEqual([['hitl.card-bridge', 'answer-write-failed',
      { decisionId: entry.id, questionId: 'auq:q1:abcde', reason: 'Error' }]]);
    expect(JSON.stringify(logs)).not.toContain('Private memo');
    expect(JSON.stringify(logs)).not.toContain('Publish');
  } finally { spy.mockRestore(); }
});

test('legacy raised events without resume still list and decide; unsafe question ids are rejected', () => {
  const store = ledger();
  const raised = store.raise(base);
  expect(JSON.parse(readFileSync(store.path, 'utf8').split('\n')[0]!).entry).not.toHaveProperty('resume');
  const reopened = new DecisionLedger({ stateDir: join(store.path, '..', '..'), now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions });
  expect(reopened.list()).toHaveLength(1);
  expect(reopened.decide(raised.id, 'a', { kind: 'human' }).status).toBe('decided');
  for (const questionId of ['../x', 'x/y', 'x\\y', '..', '', 'a%2Fb']) {
    expect(() => store.raise({ ...base, resume: { questionId } })).toThrow('invalid resume questionId');
  }
  expect(store.list({ status: 'all' })).toHaveLength(1);
});

test('delegated seat decisions are durable posthoc ledger rows, never owner decision cards', () => {
  const stateDir = root();
  const store = ledger(stateDir);
  const card = store.raise(base);
  const first = store.recordSeatDecision({ seat: 'OP', title: '예산 막힘', decision: '크레딧으로 풀기', delegation: '운영 예산 위임',
    decidedAt: '2026-09-30T23:00:00Z', refs: ['coord#123'] });
  const second = store.recordSeatDecision({ seat: 'TC', title: '발사 경로', decision: '임시 발사 경로 변경', delegation: '기술 운영 위임' });
  expect(first).toMatchObject({ id: 'SD-20261001-01', seat: 'OP', decision: '크레딧으로 풀기', reporting: 'posthoc',
    recordedAt: '2026-10-01T01:00:00.000Z', decidedAt: '2026-09-30T23:00:00.000Z', versionAtDecision: versions('2026-09-30'), refs: ['coord#123'] });
  expect(second.id).toBe('SD-20261001-02');
  expect(second.recordedAt).toBe('2026-10-01T01:00:00.000Z');
  expect(second.decidedAt).toBeUndefined();
  expect(second.versionAtDecision).toBeUndefined();
  expect(new DecisionLedger({ stateDir }).seatReport()).toEqual([first, second]);
  expect(store.seatReport({ since: '2026-10-01T00:00:00Z' })).toEqual([first, second]);
  expect(store.seatReport({ seat: 'OP' })).toEqual([first]);
  expect(store.seatReport({ since: '2026-10-01T02:00:00Z' })).toEqual([]);
  const persisted = readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(persisted[1].entry).toEqual(first);
  expect(persisted[2].entry).toEqual(second);
  expect(persisted[2].entry).not.toHaveProperty('decidedAt');
  expect(persisted[2].entry).not.toHaveProperty('versionAtDecision');
  expect(store.list()).toEqual([card]);
  expect(store.list({ status: 'all' })).toEqual([card]);
  expect(() => store.show(first.id)).toThrow('decision not found');
  expect(() => store.decide(first.id, 'a', { kind: 'human' })).toThrow('decision not found');
  expect(readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line).type)).toEqual(['raised', 'seat-recorded', 'seat-recorded']);
  expect(store.raise(base).id).toBe('D-20261001-02');
});

test('seat reporting rejects ungrounded identity and empty delegation without appending; source is idempotency guard', () => {
  const store = ledger();
  const input = { seat: 'MK' as const, title: '루프 담당표', decision: '담당표 적용', delegation: '자리 위임', refs: ['coord#456'] };
  const first = store.recordSeatDecision(input);
  for (const invalid of [
    { ...input, seat: 'S' as never }, { ...input, delegation: ' ' }, { ...input, decision: '\n' },
    { ...input, decidedAt: '2026-02-29T00:00:00Z' },
  ]) expect(() => store.recordSeatDecision(invalid)).toThrow();
  expect(() => store.recordSeatDecision(input)).toThrow('source already recorded');
  expect(() => store.seatReport({ seat: 'S' as never })).toThrow('invalid seat');
  expect(store.seatReport()).toEqual([first]);
  expect(readFileSync(store.path, 'utf8').trim().split('\n')).toHaveLength(1);
  expect(store.recordSeatDecision({ ...input, refs: ['coord#457'] }).id).toBe('SD-20261001-02');
  expect(store.recordSeatDecision({ ...input, title: '발사 경로', decision: '임시 경로 전환' }).id).toBe('SD-20261001-03');
});

test('registry lookup validates canonical seat ids while decision tracks retain legacy aliases and event shape', () => {
  const store = ledger();
  const title = resolveSeat('COO')!;
  const raised = store.raise({ ...base, raisedBy: { agent: 'codex', track: title.id as 'OP' },
    crossCheck: [{ seat: title.id, at: '2026-10-01T00:00:00Z', note: '근거 확인' }] });
  expect(raised.raisedBy.track).toBe('OP');
  expect(raised.crossCheck).toEqual([{ seat: 'OP', at: '2026-10-01T00:00:00.000Z', note: '근거 확인' }]);
  expect(store.raise({ ...base, raisedBy: { agent: 'codex', track: title.alias as 'S' } }).raisedBy.track).toBe('S');
  expect(() => store.raise({ ...base, crossCheck: [{ seat: title.alias!, at: '2026-10-01T00:00:00Z', note: 'alias not a seat' }] })).toThrow('invalid cross-check seat');
  const recorded = store.recordSeatDecision({ seat: title.id as 'OP', title: '검토', decision: '보류', delegation: '운영 위임' });
  expect(store.seatReport({ seat: title.id as 'OP' })).toEqual([recorded]);
  expect(() => store.seatReport({ seat: title.alias as never })).toThrow('invalid seat');
  // 출처: PREGATE-RED/39854-ceda7b7dec51-msb1-051042 — changed-tsc TS2769(749,47·753,56): lines 원소 타입에 entry 필드가 없어 raisedRow/recordedRow가 {type} 단신형이 되고 toEqual 오버로드가 불일치 → entry: unknown을 명시해 인자 {type, entry}와 정합.
  const lines = readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { type: string; entry: unknown; chainPrev?: string; chainSha?: string });
  const { chainPrev: genesis, chainSha: raisedSha, ...raisedRow } = lines[0]!; // DECISION-LEDGER-HUMAN-AUTH — 사슬 필드는 appendBatch가 더한 것
  expect(raisedRow).toEqual({ type: 'raised', entry: raised });
  expect(genesis).toBe('GENESIS');
  expect(raisedSha).toMatch(/^[0-9a-f]{64}$/);
  const { chainPrev: recordedPrev, chainSha: recordedSha, ...recordedRow } = lines[2]!;
  expect(recordedRow).toEqual({ type: 'seat-recorded', entry: recorded });
  expect(recordedPrev).toBe(lines[1]!.chainSha);
  expect(recordedSha).toMatch(/^[0-9a-f]{64}$/);
});

test('raise and auto-decide accept seat names (OP·MK·TC·UX) as track while old letters keep working', () => {
  const store = ledger();
  const bySeat = store.raise({ ...base, raisedBy: { agent: 'claude', track: 'OP' } });
  expect(bySeat.raisedBy.track).toBe('OP');
  const decided = store.decide(bySeat.id, 'b', { kind: 'auto', agent: 'claude', track: 'TC', delegation: 'seat delegation' });
  expect(decided.decidedBy).toEqual({ kind: 'auto', agent: 'claude', track: 'TC', delegation: 'seat delegation' });
  expect(store.raise({ ...base, raisedBy: { agent: 'codex', track: 'S' } }).raisedBy.track).toBe('S');
  expect(() => store.raise({ ...base, raisedBy: { agent: 'codex', track: 'XX' as never } })).toThrow('invalid track');
});

test('DECISION-LEDGER-HUMAN-AUTH PR-1 — human via/platformUserId are kept only in their known shapes', () => {
  const store = new DecisionLedger({ stateDir: mkdtempSync(join(tmpdir(), 'decisions-via-')), resolveVersion: () => ({ released: null, dev: null, codename: null }) });
  const raise = (title: string) => store.raise({ title, category: 'scope', scqa: { s: 'S.', c: 'C.' }, options: [{ key: 'a', label: 'A', consequence: 'x' }, { key: 'b', label: 'B', consequence: 'y' }],
    recommendation: { skipped: true, reason: 'n/a' }, raisedBy: { agent: 'codex' } });
  expect(store.decide(raise('tg').id, 'a', { kind: 'human', via: 'telegram', platformUserId: '111' }).decidedBy).toEqual({ kind: 'human', via: 'telegram', platformUserId: '111' });
  expect(store.decide(raise('junk').id, 'a', { kind: 'human', via: 'carrier-pigeon', platformUserId: 'bot123:SECRET/x' } as never).decidedBy).toEqual({ kind: 'human' });
  expect(() => store.decide(raise('imp').id, 'a', { kind: 'imported', source: 'x' } as never)).toThrow('decidedBy is required');
});

test('auto decision releases ledger lock before bus and notice effects', () => {
  const stateDir = root();
  const lock = join(stateDir, 'decisions', 'decisions.jsonl.lock');
  const observed: boolean[] = [];
  const store = new DecisionLedger({ stateDir, resolveVersion: versions,
    pointToBus: () => { observed.push(existsSync(lock)); },
    postDecisionNotice: () => { observed.push(existsSync(lock)); return 1; },
  });
  const entry = store.raise(base);
  store.decide(entry.id, 'b', { kind: 'auto', agent: 'OP', delegation: 'test' });
  expect(observed).toEqual([false, false]);
});

test('two seat writers finish while auto decision bus effect is running', () => {
  const stateDir = root();
  const moduleUrl = new URL('./decision-ledger.ts', import.meta.url).href;
  const child = `import { DecisionLedger } from ${JSON.stringify(moduleUrl)};
    const s = new DecisionLedger({stateDir: process.argv[1]});
    s.recordSeatDecision({seat:'OP', title:process.argv[2], decision:'done', delegation:'test'});`;
  let results: number[] = [];
  const store = new DecisionLedger({ stateDir, resolveVersion: versions, pointToBus: () => {
    const launcher = `const {spawn}=require('node:child_process'); const args=JSON.parse(process.argv[1]); Promise.all(['one','two'].map(t => new Promise(resolve => { const p=spawn(args[0],['-e',args[1],args[2],t],{stdio:'ignore'}); p.on('exit',resolve); }))).then(r=>{console.log(JSON.stringify(r))});`;
    const run = spawnSync(process.execPath, ['-e', launcher, JSON.stringify([process.execPath, child, stateDir])], { encoding: 'utf8', timeout: 15000 });
    results = run.status === 0 ? JSON.parse(run.stdout) : [-1];
  }});
  const entry = store.raise(base);
  store.decide(entry.id, 'b', { kind: 'auto', agent: 'OP', delegation: 'test' });
  expect(results).toEqual([0, 0]);
  expect(readFileSync(store.path, 'utf8').trim().split('\n')).toHaveLength(4);
}, 30000);

test('decision bus and notice run after lock release and three competing decisions commit', () => {
  const stateDir = root();
  let store: DecisionLedger;
  let others: string[] = [];
  const tracked: RaiseInput = { ...base, raisedBy: { ...base.raisedBy, track: 'UX' } };
  const busLocks: boolean[] = [];
  const noticeLocks: boolean[] = [];
  store = new DecisionLedger({ stateDir, resolveVersion: versions,
    pointToBus: () => {
      busLocks.push(existsSync(`${store.path}.lock`));
      if (busLocks.length === 1) {
        for (const id of others) store.decide(id, 'a', { kind: 'human' });
      }
    },
    postDecisionNotice: () => { noticeLocks.push(existsSync(`${store.path}.lock`)); return 1; },
  });
  const first = store.raise(tracked);
  others = [store.raise(tracked).id, store.raise(tracked).id];
  const result = store.decideWithDelivery(first.id, 'a', { kind: 'human' });
  expect(result.notice).toMatchObject({ status: 'sent', seat: 'UX' });
  expect(busLocks).toEqual([false, false, false]);
  expect(store.list({ status: 'decided' })).toHaveLength(3);
  expect(noticeLocks).toEqual([false, false, false]);
});


test('retry deliveries run outside ledger lock and permit reentrant ledger writes', () => {
  const stateDir = root();
  const id = 'auq:retry:abcde';
  writePendingQuestion(createPendingQuestion(id, { questions: [{ id: 'scope', header: 'Scope', question: 'Choose.', options: [
    { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
  ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  const noticeLocks: boolean[] = [];
  const answerLocks: boolean[] = [];
  const store = new DecisionLedger({ stateDir, resolveVersion: versions,
    pointToBus: () => {},
    postDecisionNotice: () => {
      noticeLocks.push(existsSync(`${store.path}.lock`));
      if (noticeLocks.length > 1) store.raise(base);
      return 1;
    },
    writeAnswer: (answer, deps) => {
      answerLocks.push(existsSync(`${store.path}.lock`));
      if (answerLocks.length === 1) throw new Error('retry');
      store.raise(base);
      writePendingQuestionAnswer(answer, deps);
    },
  });
  const entry = store.raise({ ...base, raisedBy: { ...base.raisedBy, track: 'UX' }, resume: { questionId: id } });
  const initial = store.decideWithDelivery(entry.id, 'a', { kind: 'human' });
  expect(initial.notice).toMatchObject({ status: 'sent', seat: 'UX' });
  expect(initial.delivery).toMatchObject({ ok: false, reason: 'retry' });
  expect(noticeLocks).toEqual([false]);
  expect(answerLocks).toEqual([false]);
  expect(store.retryNotice(entry.id).status).toBe('sent');
  expect(store.retryAnswer(entry.id).status).toBe('decided');
  expect(noticeLocks).toEqual([false, false]);
  expect(answerLocks).toEqual([false, false]);
  expect(store.list({ status: 'all' })).toHaveLength(3);
});

test('decideWithDelivery permits a nested decision to publish the same question first', () => {
  const stateDir = root();
  const questionId = 'auq:nested:abcde';
  writePendingQuestion(createPendingQuestion(questionId, { questions: [{ id: 'scope', header: 'Scope', question: 'Choose.', options: [
    { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
  ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  const options = { stateDir, resolveVersion: versions, pointToBus: () => {}, postDecisionNotice: () => 1 };
  const inner = new DecisionLedger(options);
  const input = { ...base, resume: { questionId } };
  const second = inner.raise(input);
  const deliveries: unknown[] = [];
  const outer = new DecisionLedger({ ...options, writeAnswer: (answer, deps) => {
    deliveries.push(inner.decideWithDelivery(second.id, 'b', { kind: 'human' }).delivery);
    writePendingQuestionAnswer(answer, deps);
  } });
  const result = outer.decideWithDelivery(outer.raise(input).id, 'a', { kind: 'human' });
  expect(deliveries).toEqual([{ ok: true, questionId }]);
  expect(result.delivery).toEqual({ ok: false, questionId, reason: 'pending question already answered differently' });
  const saved = readPendingQuestionAnswer(questionId, { root: () => stateDir });
  expect(saved.ok && saved.answer?.result.answers.scope).toBe('b) Hold');
  expect(outer.list({ status: 'decided' })).toHaveLength(2);
});

test('two processes competing to answer one question cannot overwrite the winner', async () => {
  const stateDir = root();
  const id = 'auq:race:abcde';
  writePendingQuestion(createPendingQuestion(id, { questions: [{ id: 'scope', header: 'Scope', question: 'Choose.', options: [
    { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
  ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  const store = new DecisionLedger({ stateDir, resolveVersion: versions, pointToBus: () => {}, postDecisionNotice: () => 1 });
  const ids = [store.raise({ ...base, resume: { questionId: id } }).id, store.raise({ ...base, resume: { questionId: id } }).id];
  const modulePath = resolve('src/decisions/decision-ledger.ts');
  const writerPath = resolve('src/ask-user-question/pending-questions.ts');
  const script = `import { DecisionLedger } from ${JSON.stringify(modulePath)};
import { writePendingQuestionAnswer } from ${JSON.stringify(writerPath)};
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [stateDir,id,choice] = process.argv.slice(1);
const ledger = new DecisionLedger({stateDir, resolveVersion: () => ({released:null,dev:null,codename:null}), pointToBus:()=>{}, postDecisionNotice:()=>1,
 writeAnswer: (answer,deps) => {
   // Both decisions must pass the initial answer check before either can publish.
   writeFileSync(join(stateDir, choice + '.ready'), '');
   const peer = join(stateDir, choice === 'a' ? 'b.ready' : 'a.ready');
   const deadline = Date.now() + 10000;
   const wait = new Int32Array(new SharedArrayBuffer(4));
   while (!existsSync(peer)) {
     if (Date.now() >= deadline) throw new Error('peer writer did not arrive');
     Atomics.wait(wait, 0, 0, 10);
   }
   writePendingQuestionAnswer(answer,deps);
 }});
console.log(JSON.stringify(ledger.decideWithDelivery(id,choice,{kind:'human'}).delivery));`;
  const children = ids.map((decisionId, i) => Bun.spawn([process.execPath, '-e', script, stateDir, decisionId, i ? 'b' : 'a'], { stdout: 'pipe', stderr: 'pipe' }));
  const results = await Promise.all(children.map(async child => ({ code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() })));
  expect(results.map(r => [r.code, r.err])).toEqual([[0, ''], [0, '']]);
  const deliveries = results.map(r => JSON.parse(r.out.trim()));
  expect(deliveries.filter(d => d.ok)).toHaveLength(1);
  expect(deliveries.filter(d => !d.ok)).toEqual([
    { ok: false, questionId: 'auq:race:abcde', reason: 'pending question already answered differently' },
  ]);
  const answer = readPendingQuestionAnswer(id, { root: () => stateDir });
  expect(answer.ok && answer.answer?.result.answers.scope).toBe(deliveries[0].ok ? 'a) Publish' : 'b) Hold');
});

test('DECISIONS-DECIDE-LOCK-HOLD r2 — decide re-resolves the version when origin/main moves after its snapshot', () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'decision-decide-snapshot-'));
  const repoRoot = join(rootDir, 'repo');
  const stateDir = join(rootDir, 'state');
  mkdirSync(repoRoot); mkdirSync(stateDir);
  const git = (args: string[]) => {
    const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
  };
  const release = (version: string) => {
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version }));
    git(['add', 'package.json']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', version]);
    git(['update-ref', '--create-reflog', 'refs/remotes/origin/main', 'HEAD']);
  };
  git(['init', '--quiet']);
  release('0.2.9');
  const snapshots: (string | null)[] = [];
  const entry = new DecisionLedger({ stateDir, repoRoot }).raise(base);
  // A fresh ledger takes its own snapshot in decide; origin/main moves exactly once, right after that first snapshot.
  const store = new DecisionLedger({ stateDir, repoRoot, pointToBus: () => {}, postDecisionNotice: () => 1,
    onVersionSnapshot: (head) => {
      expect(existsSync(`${store.path}.lock`)).toBe(false);
      snapshots.push(head);
      if (snapshots.length === 1) release('0.3.0');
    } });
  try {
    expect(store.decide(entry.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'test' }).status).toBe('decided');
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]).not.toBe(snapshots[1]);
    const rows = readFileSync(store.path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { type: string; version?: { dev?: string | null } });
    expect(rows.filter(row => row.type === 'decided').map(row => row.version?.dev)).toEqual(['0.3.0']);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
