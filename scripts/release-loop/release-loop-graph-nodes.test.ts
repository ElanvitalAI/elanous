import { setDefaultTimeout, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPrLand as realRunPrLand } from '../../src/cli/pr-cli.js';
import { makePrManager, type CmdRunner } from '../../src/autopilot/pr-manager.js';
import { publicNotes, runPublish as realRunPublish } from './publish-node.js';
import { runPrepare } from './prepare-node.js';
import { runUpgrade } from './upgrade-node.js';
import { runDocsLand } from './docs-land-node.js';
import { runVerify } from './verify-node.js';
import { runAutoApprove } from './auto-approve-node.js';
import type { GraphContext } from './node-verdict.js';
import { afterEach as freezeIsolationAfterEach, beforeEach as freezeIsolationBeforeEach } from 'bun:test';
import { rmSync as freezeIsolationRm } from 'node:fs';
import { resetEffectiveInstanceRoot as freezeIsolationReset } from '../../src/instance/resolve.js';

// Both freeze authorities are isolated for merge and publish fixtures: the operational root (injected or
// subprocess HOME) and the local universe (ELANOUS_STATE_DIR). Never read or write the real ~/.elanous.
let isolatedFreezeRoot = '';
let isolatedStateDirForFreeze = '';
let savedStateDirForFreeze: string | undefined;
freezeIsolationBeforeEach(() => {
  isolatedFreezeRoot = mkdtempSync(join(tmpdir(), 'pr-land-freeze-'));
  isolatedStateDirForFreeze = mkdtempSync(join(tmpdir(), 'pr-land-state-'));
  savedStateDirForFreeze = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = isolatedStateDirForFreeze;
  freezeIsolationReset();
});
freezeIsolationAfterEach(() => {
  if (savedStateDirForFreeze === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedStateDirForFreeze;
  freezeIsolationReset();
  freezeIsolationRm(isolatedFreezeRoot, { recursive: true, force: true });
  freezeIsolationRm(isolatedStateDirForFreeze, { recursive: true, force: true });
});
const runPrLand: typeof realRunPrLand = (opts = {}, deps = {}) => realRunPrLand(opts, { prodFreezeRoot: isolatedFreezeRoot, ...deps });
const runPublish: typeof realRunPublish = (run, prodFreezeRoot, clock, approvalRoot) =>
  realRunPublish(run, prodFreezeRoot ?? isolatedFreezeRoot, clock, approvalRoot);
function recordApprovalFixture() {
  const runId = 'fixture-run';
  const decidedAt = '2026-10-19T00:00:00.000Z';
  const approval = { outcome: 'approved', graphId: 'release-loop', runId, nodeId: 'approve-publish', decidedAt };
  const dir = join(isolatedStateDirForFreeze, 'graph-runs', 'release-loop');
  const file = join(dir, `${runId}.json`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ graphId: 'release-loop', runId, path: ['auto-approve', 'approve-publish', 'publish'],
    nodes: [{ nodeId: 'approve-publish', ok: true, decidedAt, output: JSON.stringify(approval) }] }));
  writeFileSync(`${file}.2.decision.json`, JSON.stringify({ nodeId: 'approve-publish', decision: 'approved', decidedAt }));
  return approval;
}

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

test('publish uses docs branch notes and page slugs when prerequisites pass', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-publish-success-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  const calls: Array<[string, string[]]> = [];
  try {
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ nodeId: 'publish', runId: 'fixture-run', input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'approve-publish': recordApprovalFixture(),
      'version-release': { outcome: 'ok', commit: 'a'.repeat(40) }, gate: { outcome: 'ok' }, pwa: { outcome: 'ok' }, prepare: { outcome: 'ok', out: root, commit: 'a'.repeat(40) }, upgrade: { outcome: 'ok' }, tui: { outcome: 'ok' }, docs: { outcome: 'ok', branch: 'release-docs/0.2.4' },
    } });
    const result = runPublish((cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'git') return { status: 0, stderr: '', stdout: args[1]?.endsWith('pages.json') ? JSON.stringify({ pages: [{ id: 'using-elanous/tasks-and-intake', source: 'release/public/docs/tasks-and-intake.md' }] }) : '# 0.2.4\n\n[Tasks and intake](tasks-and-intake.md)\n' };
      const notes = readFileSync(args[args.indexOf('--notes-file') + 1]!, 'utf8');
      expect(notes).toContain('https://docs.elanous.ai/using-elanous/tasks-and-intake');
      expect(notes).not.toContain('.md)');
      return { status: 0, stderr: '', stdout: JSON.stringify({ ok: true, published: true, tag: 'v0.2.4', assets: [] }) };
    });
    expect(result.outcome).toBe('ok');
    expect(result.tag).toBe('v0.2.4');
    expect(calls.map(([cmd]) => cmd)).toEqual(['git', 'git', 'bun']);
    expect(calls.at(-1)?.[1]).toContain('--yes');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});

test('any failed prerequisite refuses publish without calling the release command', () => {
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    for (const failed of ['gate', 'prepare', 'upgrade']) {
      const outputs: Record<string, unknown> = Object.fromEntries(['gate', 'prepare', 'upgrade', 'pwa', 'tui', 'docs'].map((node) => [node, { outcome: node === failed ? 'fail' : 'ok' }]));
      outputs['approve-publish'] = recordApprovalFixture();
      process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ nodeId: 'publish', runId: 'fixture-run', input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs });
      const result = runPublish(() => { throw new Error('release publish was called'); });
      expect(result).toMatchObject({ outcome: 'fail', verdict: 'fail' });
      expect(result.summary).toContain(failed);
    }
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; }
});

test('publish accepts measured automatic approval but refuses incomplete metrics', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-auto-publish-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    const repo = join(root, 'repo');
    const out = join(root, 'release', '0.2.5', 'prepared');
    mkdirSync(join(out, 'dist'), { recursive: true });
    mkdirSync(repo);
    writeFileSync(join(repo, '.bun-version'), `${Bun.version}\n`);
    for (let i = 0; i < 5; i++) writeFileSync(join(out, 'dist', `install-${i}`), 'fixture');
    const input = { version: '0.2.5', previousVersion: '0.2.4' };
    const outputs: GraphContext['outputs'] = {
      'version-release': { outcome: 'ok', commit: 'a'.repeat(40) }, gate: { outcome: 'ok', verdict: 'pass', introduced: [] }, pwa: { outcome: 'ok' },
      prepare: { outcome: 'ok', commit: 'a'.repeat(40), out }, upgrade: { outcome: 'ok' },
      tui: { outcome: 'ok', regress: { pass: 7, fail: 0,
        results: Array.from({ length: 7 }, (_, i) => ({ id: `R${i + 1}`, title: 'check', ok: true, reason: 'measured' })) } }, 'notes-check': { outcome: 'ok' },
      docs: { outcome: 'ok', notes: join(root, 'notes.md'), branch: 'release-docs/0.2.5' },
    };
    const approval = runAutoApprove({ runId: 'fixture-run', input, outputs }, { instanceRoot: root, repo });
    expect(approval).toMatchObject({ outcome: 'ok', decidedBy: 'release-loop metrics' });
    const metrics = approval.metrics;
    expect(metrics.some((metric) => metric.name === 'mac-smoke')).toBe(true);
    const publish = (approvalOutput: Record<string, unknown>, run: Parameters<typeof runPublish>[0]) => {
      process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ nodeId: 'publish', runId: 'fixture-run', input, outputs: { ...outputs, 'auto-approve': approvalOutput } });
      return runPublish(run);
    };
    const run = (cmd: string, args: string[]) => ({ status: 0, stderr: '', stdout: cmd === 'git'
      ? args[1]?.endsWith('pages.json') ? '{"pages":[]}' : '# 0.2.5\n\nBody\n'
      : '{"ok":true,"published":true,"tag":"v0.2.5","assets":[]}' });
    expect(publish(approval, run).outcome).toBe('ok');
    expect(publish({ ...approval, metrics: [...metrics, { name: 'mac-smoke', value: 'warn', verdict: 'pass' }] }, run).outcome).toBe('ok');
    const warningOnlyRow = metrics.find((metric) => metric.name === 'mac-smoke');
    expect(warningOnlyRow).toBeDefined();
    expect(publish({ ...approval, metrics: [...metrics, { ...warningOnlyRow!, name: 'tui-regress', value: 'warn' }] }, run).outcome).toBe('ok');
    for (const incomplete of [
      metrics.filter((metric) => metric.name !== 'installation files'),
      metrics.map((metric) => metric.name === 'installation files' ? { ...metric, verdict: 'unmeasured' as const } : metric),
    ]) {
      let calls = 0;
      const result = publish({ ...approval, metrics: incomplete }, (cmd, args) => {
        calls++;
        return run(cmd, args);
      });
      expect(result.outcome).toBe('fail');
      expect(calls).toBe(0);
    }
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});

test('publish cannot report a tag that differs from the release CLI result', () => {
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ nodeId: 'publish', runId: 'fixture-run', input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'approve-publish': recordApprovalFixture(),
      'version-release': { outcome: 'ok', commit: 'a'.repeat(40) }, gate: { outcome: 'ok' }, pwa: { outcome: 'ok' },
      prepare: { outcome: 'ok', commit: 'a'.repeat(40), out: '/tmp/prepared' }, upgrade: { outcome: 'ok' },
      tui: { outcome: 'ok' }, docs: { outcome: 'ok', branch: 'release-docs/0.2.4' },
    } });
    const run = (cmd: string, args: string[]) => ({ status: 0, stderr: '', stdout: cmd === 'git'
      ? args[1]?.endsWith('pages.json') ? JSON.stringify({ pages: [] }) : '# 0.2.4\n\nBody\n'
      : JSON.stringify({ ok: true, published: true, tag: 'v0.2.5', assets: [] }) });
    expect(() => runPublish(run)).toThrow('tag mismatch');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; }
});

test('publish refuses mismatched prepared commit without reading notes or calling release publish', () => {
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ nodeId: 'publish', runId: 'fixture-run', input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'approve-publish': recordApprovalFixture(),
      'version-release': { outcome: 'ok', commit: 'a'.repeat(40) },
      gate: { outcome: 'ok' }, pwa: { outcome: 'ok' }, prepare: { outcome: 'ok', commit: 'b'.repeat(40), out: '/tmp/prepared' },
      upgrade: { outcome: 'ok' }, tui: { outcome: 'ok' }, docs: { outcome: 'ok', branch: 'release-docs/0.2.4' },
    } });
    expect(() => runPublish(() => { throw new Error('release publish was called'); })).toThrow('prepare commit differs from release commit');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; }
});

test('wrapper exit conventions distinguish failed command from incomplete run', () => {
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    const context = { input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'version-release': { commit: 'a'.repeat(40) }, gate: { outcome: 'ok' }, pwa: { outcome: 'ok' } } };
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
    const failed = runPrepare((command) => command === 'git' ? { status: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' } : { status: 1, stdout: '{"ok":false,"error":"build failed"}', stderr: '' });
    expect(failed).toMatchObject({ outcome: 'fail', verdict: 'fail' });
    expect(() => runPrepare((command) => command === 'git' ? { status: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' } : { status: 2, stdout: '', stderr: '' })).toThrow('prepare incomplete');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; }
});

test('publish refuses failed upgrade before running any release command', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-publish-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  let calls = 0;
  try {
    const file = join(root, 'context.json');
    writeFileSync(file, JSON.stringify({ nodeId: 'publish', runId: 'fixture-run', input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'approve-publish': recordApprovalFixture(),
      gate: { outcome: 'ok' }, pwa: { outcome: 'ok' }, prepare: { outcome: 'ok' }, upgrade: { outcome: 'fail' }, tui: { outcome: 'ok' }, docs: { outcome: 'ok', branch: 'release-docs/0.2.4' },
    } }));
    process.env.ELANOUS_GRAPH_CONTEXT = file;
    const result = runPublish(() => { calls++; return { status: 0, stdout: '', stderr: '' }; });
    expect(result).toMatchObject({ outcome: 'fail', verdict: 'fail' });
    expect(result.summary).toContain('upgrade');
    expect(calls).toBe(0);
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});

/** A158 Nexus first-run receipt as `release prepare` writes it for an installed package. */
function nexusFirstRunProof(version: string) {
  const publicCommit = 'e'.repeat(40);
  return { publicCommit, e2e: { ran: true, ok: true, nexusFirstRun: {
    ok: true, versionLine: `${version} 261121_0855 ${publicCommit}`, health: 200, healthOk: true, app: 200,
    testUniverse: true, pid: 12345, ownPidStopped: true, forcedKill: false, exitCode: 0,
  } } };
}

test('prepare uses prior tag commit and release commit from graph context', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-prepare-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  const calls: string[] = [];
  try {
    const sha = 'a'.repeat(40);
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'version-release': { outcome: 'ok', commit: sha }, gate: { outcome: 'ok' }, pwa: { outcome: 'ok' } } });
    const result = runPrepare((cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      return cmd === 'git' ? { status: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' }
        : { status: 0, stdout: JSON.stringify({ manifest: { version: '0.2.4', sourceCommit: sha, distDir: join(args[args.indexOf('--out') + 1]!, 'dist'), ...nexusFirstRunProof('0.2.4') } }), stderr: '' };
    });
    expect(result.outcome).toBe('ok');
    expect(result.commit).toBe(sha);
    expect(calls[0]).toBe('git rev-parse --verify v0.2.3^{commit}');
    expect(calls[1]).toContain(`--source ${sha} --notes-from ${'b'.repeat(40)}`);
    expect(calls[1]).toContain('--out ');
    expect(() => runPrepare((cmd, args) => cmd === 'git'
      ? { status: 0, stdout: 'b'.repeat(40), stderr: '' }
      : { status: 0, stdout: JSON.stringify({ manifest: {
          version: '0.2.4', sourceCommit: sha, distDir: join(args[args.indexOf('--out') + 1]!, 'dist'),
          publicCommit: 'e'.repeat(40), e2e: { ran: true, ok: true },
        } }), stderr: '' })).toThrow('prepare A158 Nexus first-run receipt missing or failed');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});

test('graph docs refuses a missing upgrade output without generating documentation', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-docs-missing-upgrade-'));
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  try {
    mkdirSync(join(root, 'release/9.9.9'), { recursive: true });
    mkdirSync(join(root, 'release/public/docs/releases'), { recursive: true });
    mkdirSync(join(root, 'website'), { recursive: true });
    writeFileSync(join(root, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', in: [] }));
    writeFileSync(join(root, 'website/pages.json'), JSON.stringify({ pages: [] }));
    const graphContext = JSON.stringify({ input: { version: '9.9.9', previousVersion: '0.2.3', base: root }, outputs: { 'approve-publish': recordApprovalFixture(),
      gate: { outcome: 'ok' }, prepare: { outcome: 'ok' }, tui: { outcome: 'ok' },
    } });
    const run = spawnSync(process.execPath, [join(import.meta.dir, 'docs-node.ts'), '--json'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_GRAPH_CONTEXT: graphContext, ELANOUS_STATE_DIR: root },
    });
    expect(run.status).toBe(1);
    const result = JSON.parse(run.stdout.trim().split('\n').at(-1)!);
    expect(result).toMatchObject({ outcome: 'error', verdict: 'fail' });
    expect(result.summary).toContain('upgrade did not pass');
    expect(readFileSync(join(root, 'website/pages.json'), 'utf8')).toBe('{"pages":[]}');
    expect(() => readFileSync(notes, 'utf8')).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('upgrade reports stderr-only failure reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-upgrade-stderr-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    const candidate = join(root, 'elanous.tgz');
    writeFileSync(candidate, 'fake');
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'approve-publish': recordApprovalFixture(),
      prepare: { outcome: 'ok', candidate, commit: 'a'.repeat(40) }, 'version-release': { outcome: 'ok', commit: 'a'.repeat(40) },
    } });
    const result = runUpgrade(() => ({ status: 2, stdout: '', stderr: 'candidate archive cannot be opened\n' }));
    expect(result).toMatchObject({ outcome: 'error', verdict: 'fail' });
    expect(result.summary).toBe('upgrade failed (rc=2): candidate archive cannot be opened');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});

test('upgrade rejects incomplete verdict even on successful shell exit', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-upgrade-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    const candidate = join(root, 'elanous.tgz');
    writeFileSync(candidate, 'fake');
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { prepare: { outcome: 'ok', candidate, commit: 'a'.repeat(40) }, 'version-release': { outcome: 'ok', commit: 'a'.repeat(40) } } });
    const result = runUpgrade(() => ({ status: 0, stdout: 'ubuntu:24.04 [upgrade] verdict ok\n', stderr: '' }));
    expect(result.outcome).toBe('fail');
    expect(result.summary).toContain('upgrade failed');
    const complete = runUpgrade(() => ({ status: 0, stdout: 'ubuntu:24.04  [upgrade] verdict ok\ndebian:12  [upgrade] verdict ok\n', stderr: '' }));
    expect(complete.outcome).toBe('ok');
    // 0.2.4: the check script appends `from= to=` after the verdict word.
    const suffixed = runUpgrade(() => ({ status: 0, stdout: 'ubuntu:24.04  [upgrade] verdict ok from=0.2.3 to=«0.2.4 0b373c7»\ndebian:12  [upgrade] verdict ok from=0.2.3 to=«0.2.4 0b373c7»\n', stderr: '' }));
    expect(suffixed.outcome).toBe('ok');
    const notOk = runUpgrade(() => ({ status: 0, stdout: 'ubuntu:24.04  [upgrade] verdict okay\ndebian:12  [upgrade] verdict ok\n', stderr: '' }));
    expect(notOk.outcome).not.toBe('ok');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});

test('docs land requires publish; after merge deploy precedes cleanup', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-docs-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  const calls: string[] = [];
  try {
    const context = { input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { publish: { outcome: 'fail', tag: 'v0.2.4' }, docs: { branch: 'release-docs/0.2.4', worktree: join(root, 'tree') } } };
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
    expect(() => runDocsLand(() => { throw new Error('called before publish'); })).toThrow('publish must succeed');
    context.outputs.publish.outcome = 'ok';
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
    mkdirSync(join(root, 'tree'));
    const result = runDocsLand((cmd, args, cwd) => {
      calls.push(`${cmd} ${args.join(' ')} @ ${cwd ?? '.'}`);
      if (cmd === 'git' && args[0] === 'cat-file') return { status: 1, stdout: '', stderr: '' };   // 노트가 아직 main 에 없다
      return { status: 0, stdout: cmd === 'git' && args[0] === 'rev-parse' ? 'a'.repeat(40) : cmd === 'bun' && args.includes('land') ? '✓ find: NONE\n✓ upsert-ready: https://github.com/example/pull/1 (새 PR)\n✓ merge: squash https://github.com/example/pull/1' : '', stderr: '' };
    });
    expect(result.outcome).toBe('ok');
    context.outputs.publish.tag = 'v0.2.5';
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
    expect(() => runDocsLand(() => { throw new Error('land called for wrong tag'); })).toThrow('published tag/version mismatch');
    expect(calls.slice(0, 8).map((s) => s.split(' ')[0])).toEqual(['git', 'git', 'bun', 'git', 'git', 'git', 'bun', 'bun']);
    expect(calls[0]).toContain('fetch origin main');
    expect(calls[1]).toContain('cat-file -e origin/main:release/public/docs/releases/0.2.4.md');
    expect(calls[2]).toContain(`--cwd ${join(root, 'tree')}`);
    expect(calls[3]).toContain('fetch origin main');
    expect(calls[5]).toContain(`worktree add --detach`);
    expect(calls[5]).toContain('a'.repeat(40));
    expect(calls[6]).toContain('install --frozen-lockfile');
    expect(calls[7]).toContain('deploy-pages.ts --remote msb1 --yes @ ');
    expect(calls[7]).toContain('/release-docs-deploy-');
    expect(calls.at(-1)).toContain('worktree remove --force');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});

test('pr land creates a missing docs PR before merging it', async () => {
  const calls: string[] = [];
  const lines: string[] = [];
  const url = 'https://github.com/example/repo/pull/42';
  const cwd = '/tmp/release-docs-fixture/tree';
  const run: CmdRunner = (command, args) => {
    if (command === 'gh' && args[0] === 'pr') {
      calls.push(`gh ${args.slice(0, 2).join(' ')}`);
      if (args[1] === 'list') return { ok: true, out: '' };
      if (args[1] === 'create') {
        expect(args).toContain('--head');
        expect(args).toContain('release-docs/0.2.4');
        expect(args).toContain('--base');
        expect(args).toContain('main');
        return { ok: true, out: url };
      }
      if (args[1] === 'merge') return { ok: true, out: '' };
      if (args[1] === 'view') return { ok: false, out: '' };
    }
    if (command === 'git' && args.includes('push')) calls.push('git push');
    // landCurrentHead re-reads the checked-out branch right before push.
    if (command === 'git' && args.includes('symbolic-ref')) return { ok: true, out: 'refs/heads/release-docs/0.2.4' };
    return { ok: true, out: command === 'git' && args.includes('rev-list') ? '1' : command === 'git' && args[0] === 'remote' && args[1] === 'get-url' ? 'https://github.com/example/repo.git' : '' };
  };
  const code = await runPrLand({ cwd }, {
    manager: makePrManager(run), currentBranch: () => 'release-docs/0.2.4', resolveBase: () => 'origin/main',
    run,
    listUnfinishedRuns: () => [], listOpenPrs: () => [], isInteractive: () => false,
    queryRunningRuns: () => ({ entries: [] }) as never,
    runTypecheckGate: () => true, runIsolationGate: () => true, runMockModuleRestoreGate: () => true,
    runModelHardcodeGate: () => true, runDaemonPortGate: () => true, runPublicLeakGate: () => 0,
    runTestInterferenceGate: async () => 0, runAndroidGate: () => true, runIosGate: () => true, runPwaGate: () => true,
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
  });
  expect(code).toBe(0);
  expect(calls).toEqual(['gh pr list', 'git push', 'gh pr list', 'gh pr create', 'gh pr merge', 'gh pr view', 'gh pr view']);
  expect(lines.some((line) => line.includes('✓ upsert-ready:') && line.includes('(새 PR)'))).toBe(true);
  expect(lines.some((line) => line.includes('✓ merge: squash'))).toBe(true);
});

test('docs land refuses an upsert-only response without merge and never deploys', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-docs-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  const calls: string[] = [];
  try {
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'approve-publish': recordApprovalFixture(),
      publish: { outcome: 'ok', tag: 'v0.2.4' }, docs: { branch: 'release-docs/0.2.4', worktree: join(root, 'tree') },
    } });
    mkdirSync(join(root, 'tree'));
    expect(() => runDocsLand((cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (cmd === 'git' && args[0] === 'cat-file') return { status: 1, stdout: '', stderr: '' };
      return { status: 0, stdout: '✓ upsert-ready: https://github.com/example/pull/1 (새 PR)', stderr: '' };
    })).toThrow('docs land incomplete');
    expect(calls.filter((c) => c.startsWith('bun '))).toEqual([`bun bin/elanous.mjs pr land --cwd ${join(root, 'tree')}`]);
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});

test('verify requires deployed docs and a live release notes page', () => {
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    const context = { input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: { 'docs-land': { outcome: 'fail' }, publish: { outcome: 'ok', tag: 'v0.2.4' } } };
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
    expect(() => runVerify(() => { throw new Error('called before deploy'); })).toThrow('docs must land');
    context.outputs['docs-land'].outcome = 'ok';
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
    const { nexusFirstRun } = nexusFirstRunProof('0.2.4').e2e;
    expect(runVerify(() => ({ status: 0, stdout: JSON.stringify({ ok: true, notesPage: 'missing', nexusFirstRun }), stderr: '' })).outcome).toBe('fail');
    // A158: a live notes page alone is not enough — the installed package must also pass the Nexus first run.
    expect(runVerify(() => ({ status: 0, stdout: JSON.stringify({ ok: true, notesPage: 'ok' }), stderr: '' })).outcome).toBe('fail');
    expect(runVerify(() => ({ status: 0, stdout: JSON.stringify({ ok: true, notesPage: 'ok', nexusFirstRun }), stderr: '' })).outcome).toBe('ok');
    context.outputs.publish.tag = 'v0.2.5';
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
    expect(() => runVerify(() => { throw new Error('verify called for wrong tag'); })).toThrow('published tag/version mismatch');
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; }
});

test('publish body resolves flat markdown links through pages slug', () => {
  const pages = { pages: [{ id: 'using-elanous/tasks-and-intake', source: 'release/public/docs/tasks-and-intake.md' }] };
  const body = publicNotes('# 0.2.4\n\n[Tasks and intake](tasks-and-intake.md)\n', pages);
  expect(body).toContain('[Tasks and intake](https://docs.elanous.ai/using-elanous/tasks-and-intake)');
  expect(body).not.toContain('.md)');
  expect(body).not.toContain('# 0.2.4');
});


test('publish refuses when approve-publish did not approve, without calling any command', () => {
  const calls: string[] = [];
  const previous = process.env.ELANOUS_GRAPH_CONTEXT;
  try {
    for (const approval of [undefined, { outcome: 'rejected' }, null]) {
      const outputs: Record<string, unknown> = Object.fromEntries(['gate', 'prepare', 'upgrade', 'pwa', 'tui', 'docs'].map((node) => [node, { outcome: 'ok' }]));
      if (approval !== undefined) outputs['approve-publish'] = approval;
      process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ nodeId: 'publish', runId: 'fixture-run', input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs });
      const result = runPublish((cmd, args) => { calls.push(`${cmd} ${args.join(' ')}`); return { status: 0, stdout: '', stderr: '' }; });
      expect(result.outcome).toBe('fail');
      expect(result.summary).toContain('approve-publish');
    }
    expect(calls).toEqual([]);
  } finally { if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = previous; }
});


test('docs land retry: notes already on main → skip pr land and resume at deploy', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-docs-'));
  const prior = process.env.ELANOUS_GRAPH_CONTEXT;
  const calls: string[] = [];
  try {
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '0.2.4', previousVersion: '0.2.3' }, outputs: {
      publish: { outcome: 'ok', tag: 'v0.2.4' }, docs: { branch: 'release-docs/0.2.4', worktree: join(root, 'tree') } } });
    const result = runDocsLand((cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      return { status: 0, stdout: cmd === 'git' && args[0] === 'rev-parse' ? 'b'.repeat(40) : '', stderr: '' };   // cat-file 0 = 이미 main 에 있다 · 워크트리는 앞 판이 지웠다
    });
    expect(result.outcome).toBe('ok');
    expect(calls.some((c) => c.includes('pr land'))).toBe(false);
    expect(calls.some((c) => c.includes('deploy-pages.ts --remote msb1 --yes'))).toBe(true);
  } finally { if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prior; rmSync(root, { recursive: true, force: true }); }
});
