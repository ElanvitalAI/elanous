// HOT-FILE-SPLIT-RELEASE-LOOP-GRAPH-TEST-A2F394 — split from release-loop-graph.test.ts (behavior-invariant).
import { setDefaultTimeout, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as yaml } from 'yaml';
import { decideGraphApproval, runGraph as runGraphActual, type GraphRunOptions, type GraphRunState } from '../../src/graph-runner/runner.js';
import { collectGraphEvents } from '../../src/graph-runner/graph-notify.js';
import { runPrLand as realRunPrLand } from '../../src/cli/pr-cli.js';
import { ClaimsLedger } from '../../src/claims/claims-ledger.js';
import { addItem, setItem } from '../../src/release-loop/checklist.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../src/elanous-config-dir.js';
import { runPublish as realRunPublish } from './publish-node.js';
import { runAutoApprove } from './auto-approve-node.js';
import { classifyGateShadow } from './gate-triage-node.js';
import { runVaultNote } from './vault-note-node.js';
import type { GraphContext } from './node-verdict.js';
import { simCli } from '../../src/ux-sim/in-process-cli.js';
import {
  isolatedFreezeRoot, runPrLand, runPublish, runGraph, graphPath,
  elapsedSeconds, releaseDurations,
} from './release-loop-graph.test-harness.js';

test('partial public publish waits for human approval and continues after publish without repeating it', () => {
  const graph = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8')) as {
    nodes: Array<{ id: string; type: string; recipe?: string }>;
    edges: Array<{ from: string; map?: Record<string, string> }>;
  };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { approval?: string; timeout_ms?: number }>;
  expect(graph.nodes.find((node) => node.id === 'approve-continue')).toMatchObject({ type: 'hitl', recipe: 'approval:continue-publish' });
  expect(graph.edges.find((edge) => edge.from === 'publish')?.map).toEqual({ ok: 'npm-publish', partial: 'approve-continue', unknown: 'approve-continue', fail: 'approve-continue', error: 'approve-continue' });
  expect(graph.edges.find((edge) => edge.from === 'approve-continue')?.map).toEqual({ ok: 'npm-publish', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(recipes['continue-publish']?.approval).toContain('npm-publish');
  expect(recipes['publish-command']?.timeout_ms).toBe(5_400_000);
});

test('partial publish resumes the same run at npm-publish after HITL without invoking publish twice', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-partial-publish-hitl-'));
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const calls: string[] = [];
  const runBash = async (body: string) => {
    calls.push(body);
    if (body.includes('bun scripts/release-loop/publish-node.ts')) return { exitCode: 2,
      stdout: JSON.stringify({ outcome: 'error', verdict: 'fail', partialPublish: { tag: 'v9.9.9', published: true },
        publishProcess: { status: null, stdout: '{"published":true}', stderr: 'timeout' } }) + '\n', stderr: '' };
    return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: 'fixture' }) + '\n', stderr: '' };
  };
  try {
    const first = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash } });
    expect(first.status).toBe('awaiting-approval');
    expect(first.path.slice(-2)).toEqual(['publish', 'approve-continue']);
    expect(first.pending?.nodeId).toBe('approve-continue');
    expect(calls.filter((body) => body.includes('bun scripts/release-loop/publish-node.ts'))).toHaveLength(1);
    decideGraphApproval(first.graphId, first.runId, 'approved', 'fixture-approver', root);
    const resumed = await runGraph(graphPath, { resumeRunId: first.runId, deps: { root, runBash } });
    expect(resumed.runId).toBe(first.runId);
    expect(resumed.status).toBe('done');
    expect(resumed.path).toContain('npm-publish');
    expect(calls.filter((body) => body.includes('bun scripts/release-loop/publish-node.ts'))).toHaveLength(1);
    expect(calls.some((body) => body.includes('npm-publish-node.ts'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unknown publish status waits for human approval before npm-publish', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-unknown-publish-hitl-'));
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const calls: string[] = [];
  const runBash = async (body: string) => {
    calls.push(body);
    if (body.includes('bun scripts/release-loop/publish-node.ts')) return { exitCode: 0,
      stdout: JSON.stringify({ outcome: 'unknown', verdict: 'fail', summary: 'publication status is unknown',
        partialPublish: { published: 'unknown', pendingAssetsKnown: false, assetsVerified: false },
        publishProcess: { status: null, stdout: '', stderr: 'publish timed out without a result' } }) + '\n', stderr: '' };
    return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: 'fixture' }) + '\n', stderr: '' };
  };
  try {
    const first = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash } });
    expect(first.status).toBe('awaiting-approval');
    expect(first.path.slice(-2)).toEqual(['publish', 'approve-continue']);
    expect(first.pending?.nodeId).toBe('approve-continue');
    expect(calls.filter((body) => body.includes('bun scripts/release-loop/publish-node.ts'))).toHaveLength(1);
    expect(calls.some((body) => body.includes('npm-publish-node.ts'))).toBe(false);
    decideGraphApproval(first.graphId, first.runId, 'approved', 'fixture-approver', root);
    const resumed = await runGraph(graphPath, { resumeRunId: first.runId, deps: { root, runBash } });
    expect(resumed.runId).toBe(first.runId);
    expect(resumed.status).toBe('done');
    expect(resumed.path).toContain('npm-publish');
    expect(calls.filter((body) => body.includes('bun scripts/release-loop/publish-node.ts'))).toHaveLength(1);
    expect(calls.some((body) => body.includes('npm-publish-node.ts'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('npm publish failure is fail-closed; only a successful publish continues to docs land', async () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const raw = yaml(readFileSync(graphPath, 'utf8')) as { nodes: Array<{ id: string; type: string; recipe?: string; max_visits: number }>; edges: Array<{ from: string; map: Record<string, string> }> };
  // Preserve the legacy assertion vocabulary while reading the graph's id/type schema.
  const graph = { ...raw, nodes: raw.nodes.map((node) => ({ ...node, node_id: node.id, kind: node.type })) };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string; timeout_ms?: number }>;
  // source: 내부 문서 `RFC-graph-workflow-unification-2026-10-08`
  expect(graph.nodes.find((node) => node.id === 'npm-publish')).toMatchObject({ type: 'git', recipe: 'cmd:npm-publish', max_visits: 1 });
  // source: 내부 문서 `RFC-graph-workflow-unification-2026-10-08`
  expect(graph.nodes.find((node) => node.node_id === 'npm-publish')).toMatchObject({ kind: 'git', recipe: 'cmd:npm-publish', max_visits: 1 });
  expect(graph.edges.find((edge) => edge.from === 'publish')?.map).toEqual({ ok: 'npm-publish', partial: 'approve-continue', unknown: 'approve-continue', fail: 'approve-continue', error: 'approve-continue' });
  expect(graph.edges.find((edge) => edge.from === 'npm-publish')?.map).toEqual({ ok: 'release-published-event', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(recipes['npm-publish']).toEqual({ command: 'bun scripts/release-loop/npm-publish-node.ts', timeout_ms: 4_500_000 });
  expect(recipes['npm-publish']?.timeout_ms).toBeGreaterThan(40 * 60_000 + 2 * 300_000 + 83 * 15_000);
  for (const outcome of ['fail', 'error'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'release-npm-failure-'));
    const commands: string[] = [];
    try {
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (body) => {
        commands.push(body);
        return {
          exitCode: body.includes('npm-publish-node.ts') ? outcome === 'fail' ? 1 : 2 : 0,
          stdout: JSON.stringify(body.includes('npm-publish-node.ts') ? { outcome, verdict: 'fail', summary: 'E401' } : { outcome: 'ok', verdict: 'pass', summary: 'fake' }) + '\n', stderr: '',
        };
      } } });
      expect(state.status).toBe('failed');
      expect(state.path.slice(-3)).toEqual(['npm-publish', 'traffic-failed-restore', 'failed']);
      expect(JSON.parse(String(state.nodes.find((node) => node.nodeId === 'npm-publish')?.output))).toMatchObject({ outcome, summary: 'E401' });
      expect(commands.some((command) => command.includes('docs-land-node.ts'))).toBe(false);
      expect(commands.some((command) => command.includes('verify-node.ts'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('published graph vault-note recipe renders the cutoff manifest and keeps the route to ops-upgrade', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-vault-graph-'));
  const vault = join(root, 'vault');
  const version = '0.2.14';
  const cut = 'a'.repeat(40);
  try {
    const graph = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8')) as { nodes: Array<{ id: string; recipe?: string }>; edges: Array<{ from: string; map: Record<string, string> }> };
    const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string }>;
    expect(graph.nodes.find((node) => node.id === 'vault-note')?.recipe).toBe('cmd:vault-note');
    expect(recipes['vault-note']?.command).toBe('bun scripts/release-loop/vault-note-node.ts');
    // The vault note always continues to the release story, which then always continues to ops-upgrade (#24052).
    expect(graph.edges.find((edge) => edge.from === 'vault-note')?.map).toEqual({ ok: 'release-story', fail: 'release-story', error: 'release-story' });
    expect(graph.edges.find((edge) => edge.from === 'release-story')?.map).toEqual({ ok: 'ops-upgrade', fail: 'ops-upgrade', error: 'ops-upgrade' });
    const dir = join(root, 'release', version);
    mkdirSync(join(dir, 'prepared'), { recursive: true });
    writeFileSync(join(dir, 'release.json'), JSON.stringify({ version, tag: `v${version}`, sourceCommit: cut, publishedAt: '2026-10-05T09:00:00Z', publicRepo: 'ElanvitalAI/elanous' }));
    writeFileSync(join(dir, 'prepared', 'notes-draft.md'), '# Release\n- Change\n');
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version, baseline: { sha: 'b'.repeat(40) }, cutoff: { sha: cut }, in: [
      { sha: 'c'.repeat(40), title: '하니스 "검증" 개선', prNumber: 1, line: '하니스 "검증" 개선' },
      { sha: '', title: '지식 교훈 축적', line: '지식 교훈 축적' },
    ] }));
    expect(runVaultNote({ input: { version, previousVersion: '0.2.13' }, outputs: { verify: { outcome: 'ok' } } },
      { instanceRoot: root, productionRoot: root, vaultRoot: vault, checklist: () => [] }).outcome).toBe('ok');
    const content = readFileSync(join(vault, '40. Project/엘라누스 릴리스/0.x/0.2/엘라누스 v0.2.14 (2026-10-05).md'), 'utf8');
    expect(content).toContain('### 하니스 (1건)\n\n- 하니스 "검증" 개선 (#1)');
    expect(content).toContain('### 지식·교훈 (1건)\n\n- 지식 교훈 축적');
    expect(yaml(content.split('---\n')[1]!)).toMatchObject({ title: '엘라누스 v0.2.14 — 하니스 "검증" 개선 · 지식 교훈 축적' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ops-upgrade runs after verify and a failed host does not undo publication or dev bump', async () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const graph = yaml(readFileSync(graphPath, 'utf8')) as { nodes: Array<{ id: string; type: string; recipe?: string; max_visits: number }>; edges: Array<{ from: string; map: Record<string, string> }> };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string; timeout_ms?: number }>;
  expect(graph.nodes.find((node) => node.id === 'ops-upgrade')).toMatchObject({ type: 'agent', recipe: 'cmd:ops-upgrade', max_visits: 1 });
  expect(graph.edges.find((edge) => edge.from === 'verify')?.map).toEqual({ ok: 'desktop-build', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'traffic-verify-complete')?.map).toEqual({ ok: 'pwa-formal-update', fail: 'pwa-formal-update', error: 'pwa-formal-update' });
  expect(graph.nodes.find((node) => node.id === 'pwa-formal-update')).toMatchObject({ type: 'gate', recipe: 'cmd:pwa-formal-update' });
  expect(graph.edges.find((edge) => edge.from === 'pwa-formal-update')?.map).toEqual({ ok: 'vault-note', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  expect(graph.edges.find((edge) => edge.from === 'ops-upgrade')?.map).toEqual({ ok: 'release-showcase', fail: 'release-showcase', error: 'release-showcase' });
  expect(graph.edges.find((edge) => edge.from === 'release-showcase')?.map).toEqual({ ok: 'desktop-win-verdict', fail: 'desktop-win-verdict', error: 'desktop-win-verdict' });
  expect(recipes['ops-upgrade']).toEqual({ command: 'bun scripts/release-loop/ops-upgrade-node.ts', timeout_ms: 1_200_000 });
  const root = mkdtempSync(join(tmpdir(), 'release-ops-failed-'));
  try {
    const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (body) => ({
      exitCode: body.includes('ops-upgrade-node.ts') ? 1 : 0,
      stdout: JSON.stringify(body.includes('ops-upgrade-node.ts')
        ? { outcome: 'fail', verdict: 'fail', hosts: [{ host: 'msb1', ok: false, before: '9.9.8', after: '', error: '공급원에 판 없음 (404)' }] }
        : { outcome: 'ok', verdict: 'pass', summary: 'fake' }) + '\n', stderr: '',
    }) } });
    expect(state.status).toBe('done');
    expect(state.path.slice(-19)).toEqual(['publish', 'npm-publish', 'release-published-event', 'traffic-npm-published', 'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-assets-upload', 'desktop-feed-release', 'release-outside-update-check', 'traffic-verify-complete', 'pwa-formal-update', 'vault-note', 'release-story', 'ops-upgrade', 'release-showcase', 'desktop-win-verdict', 'done']);
    expect(state.fanOuts?.['traffic-npm-published:ok']?.branches['version-dev-bump']).toMatchObject({ status: 'done' });
    expect(JSON.parse(String(state.nodes.find((node) => node.nodeId === 'ops-upgrade')?.output))).toMatchObject({ outcome: 'fail', hosts: [{ host: 'msb1', ok: false }] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('release story follows vault note and every outcome continues to ops upgrade', async () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const graph = yaml(readFileSync(graphPath, 'utf8')) as {
    nodes: Array<{ id: string; type: string; recipe?: string; max_visits: number }>;
    edges: Array<{ from: string; map: Record<string, string> }>;
  };
  const recipes = yaml(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8')) as Record<string, { command?: string; timeout_ms?: number }>;
  expect(graph.nodes.find((node) => node.id === 'release-story')).toMatchObject({ type: 'gate', recipe: 'cmd:release-story', max_visits: 1 });
  expect(recipes['release-story']).toEqual({ command: 'bun scripts/release-story/draft.ts --graph', timeout_ms: 600000 });
  expect(graph.edges.find((edge) => edge.from === 'vault-note')?.map).toEqual({ ok: 'release-story', fail: 'release-story', error: 'release-story' });
  expect(graph.edges.find((edge) => edge.from === 'release-story')?.map).toEqual({ ok: 'ops-upgrade', fail: 'ops-upgrade', error: 'ops-upgrade' });
  for (const outcome of ['ok', 'fail', 'error'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'release-story-route-'));
    try {
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: async (body) => ({
        exitCode: body.includes('release-story/draft.ts') ? outcome === 'ok' ? 0 : outcome === 'fail' ? 1 : 2 : 0,
        stdout: JSON.stringify(body.includes('release-story/draft.ts') ? { outcome, verdict: outcome === 'ok' ? 'pass' : 'fail', summary: 'injected story result' } : { outcome: 'ok', verdict: 'pass' }) + '\n', stderr: '',
      }) } });
      expect(state.status).toBe('done');
      expect(state.path.slice(-6)).toEqual(['vault-note', 'release-story', 'ops-upgrade', 'release-showcase', 'desktop-win-verdict', 'done']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('0.2.14 published graph executes the real story recipe into the isolated release directory and MK inbox once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-story-published-'));
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const version = '0.2.14';
  const story = join(root, 'release', version, 'story');
  const requests = join(root, 'seat-requests', 'requests.jsonl');
  try {
    const checklistDir = join(root, 'release', version);
    mkdirSync(checklistDir, { recursive: true });
    setElanousConfigDir(root);
    addItem(version, { id: 'STORY_214', title: 'New reading mode — details' });
    setItem(version, 'STORY_214', { status: 'green' }, 'JUD-1');
    const ledger = new ClaimsLedger({ stateDir: root });
    ledger.add({ id: 'EXPORT_214', claim: 'New export mode is available.', audience: 'personal', owner: 'MK' });
    ledger.verify('EXPORT_214', { value: 'yes', command: 'bun measure-export.ts', measuredAt: new Date().toISOString(),
      validUntil: new Date(Date.now() + 86400000).toISOString(), by: 'MK' });
    ledger.link('EXPORT_214', { cell: 'STORY_214', version });
    // 실제 release/next.md 는 판 올림마다 비워진다 — 시험은 자기 판 노트 픽스처를 쓴다.
    const nextFixture = join(root, 'next.md');
    writeFileSync(nextFixture, '# next\n\n## User\n\n- A new public guide shows how to attach a coding session to an elanous seat.\n');
    const runBash = async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
      if (body.includes('release-story/draft.ts')) {
        const child = spawnSync(process.execPath, [join(import.meta.dir, '../release-story/draft.ts'), '--graph'], {
          cwd: join(import.meta.dir, '../..'), encoding: 'utf8', env: { ...opts.env, ELANOUS_STATE_DIR: root, ELANOUS_RELEASE_NEXT_PATH: nextFixture },
        });
        return { exitCode: child.status ?? 2, stdout: child.stdout, stderr: child.stderr };
      }
      return { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass"}\n', stderr: '' };
    };
    for (let i = 0; i < 2; i++) {
      const state = await runGraph(graphPath, { input: { version, previousVersion: '0.2.13' }, deps: { root, runBash } });
      expect(state.status).toBe('done');
      expect(state.path.slice(-6)).toEqual(['vault-note', 'release-story', 'ops-upgrade', 'release-showcase', 'desktop-win-verdict', 'done']);
      expect(JSON.parse(String(state.nodes.find((node) => node.nodeId === 'release-story')?.output))).toMatchObject({ outcome: 'ok', status: 'drafted' });
    }
    const announcement = readFileSync(join(story, 'announcement.md'), 'utf8');
    expect(announcement).toContain(version);
    const next = readFileSync(nextFixture, 'utf8');
    const selected = next.split(/\r?\n/).find((line) => /^- (?:feat — )?A new public guide/.test(line))?.replace(/^- (?:feat — )?/, '');
    expect(selected).toBeDefined();
    expect(announcement).toContain(`새 종류 후보: ${selected}\n- 출처: release/next.md\n- 재측정: 확인 명령 없음 — 게시 전 확인`);
    expect(announcement).not.toContain('재측정: bun measure-export.ts');
    expect(announcement).toContain('New export mode is available.');
    expect(announcement).toContain('CMO 게시 판단');
    expect(readFileSync(join(story, 'site-news.md'), 'utf8')).toContain(version);
    expect(readFileSync(join(story, 'manual-candidates.md'), 'utf8')).toContain('STORY_214 · New reading mode · 매뉴얼 언급 없음');
    const rows = readFileSync(requests, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, string>);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: `release-story:${version}`, seat: 'MK', source: 'release-story', version,
      status: 'pending', text: `${version} 공지 초안 준비됨: ${story}` });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

type GraphNotifySetting = boolean | string | { on?: string | string[]; enabled?: boolean };
type ReleaseGraphNode = { node_id: string; notify?: GraphNotifySetting; max_visits: number };

const GRAPH_NOTIFY_KNOWN = new Set(['always', 'all', 'node', 'ok', 'fail', 'success', 'failure', 'approval']);

function notifyOnValues(notify: GraphNotifySetting | undefined): string[] {
  if (notify === undefined || typeof notify === 'boolean') return [];
  if (typeof notify === 'string') return [notify];
  if (notify.on === undefined) return [];
  return Array.isArray(notify.on) ? notify.on : [notify.on];
}

test('measured graph decision publishes without human approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-auto-wiring-'));
  const repo = join(root, 'repo');
  const out = join(root, 'release', '0.2.5', 'prepared');
  const dist = join(out, 'dist');
  const graph = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const commands: string[] = [];
  try {
    mkdirSync(repo);
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(repo, '.bun-version'), `${Bun.version}\n`);
    for (let i = 0; i < 5; i++) writeFileSync(join(dist, `install-${i}`), 'fixture');
    const fake = async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
      commands.push(body);
      if (body.includes('auto-approve-node.ts')) {
        const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as GraphContext;
        const result = runAutoApprove(context, { instanceRoot: root, repo });
        return { exitCode: result.outcome === 'ok' ? 0 : 1, stdout: JSON.stringify(result) + '\n', stderr: '' };
      }
      const nodeId = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId;
      const fields = nodeId === 'tui'
        ? { regress: { pass: 7, fail: 0, results: Array.from({ length: 7 }, (_, i) => ({ id: `R${i + 1}`, title: 'check', ok: true, reason: 'measured' })) } }
        : body.includes('gate-node.ts') ? { introduced: [] } : body.includes('prepare-node.ts') ? { out }
          : body.includes('docs-node.ts') ? { notes: join(root, 'notes.md') } : {};
      return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', ...fields }) + '\n', stderr: '' };
    };
    const state = await runGraph(graph, { input: { version: '0.2.5', previousVersion: '0.2.4' }, deps: { root, runBash: fake } });
    const durations = releaseDurations(state);
    expect(durations.totalSeconds).toBeNumber();
    expect(durations.gateToPublishSeconds).toBeNumber();
    // This is an isolated fake-run clock check, not a post-change production speedup measurement.
    expect(state.status).toBe('done');
    expect(state.path).toContain('auto-approve');
    expect(state.path).not.toContain('approve-publish');
    expect(state.nodes.find((n) => n.nodeId === 'auto-approve')?.output).toContain('release-loop metrics');
    expect(commands.some((body) => body.includes('publish-node.ts'))).toBe(true);
    expect(readFileSync(join(root, 'release', '0.2.5', 'auto-approval.md'), 'utf8')).toContain('| 8 | installation files |');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('4/7 TUI result reaches HITL in the same graph run and cannot publish before approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-tui-hitl-'));
  const repo = join(root, 'repo');
  const out = join(root, 'release', '0.2.5', 'prepared');
  const graph = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const published: string[] = [];
  try {
    mkdirSync(repo);
    mkdirSync(join(out, 'dist'), { recursive: true });
    writeFileSync(join(repo, '.bun-version'), `${Bun.version}\n`);
    for (let i = 0; i < 5; i++) writeFileSync(join(out, 'dist', `install-${i}`), 'fixture');
    const runBash = async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
      const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as GraphContext;
      if (context.nodeId === 'auto-approve') {
        const result = runAutoApprove(context, { instanceRoot: root, repo });
        return { exitCode: result.outcome === 'ok' ? 0 : 1, stdout: JSON.stringify(result) + '\n', stderr: '' };
      }
      if (context.nodeId === 'publish') {
        const prior = process.env.ELANOUS_GRAPH_CONTEXT;
        process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(context);
        try {
          const result = runPublish((command, args) => {
            if (command === 'git') return { status: 0, stdout: args[1]?.endsWith('pages.json')
              ? JSON.stringify({ pages: [] }) : '# 0.2.5\n\nRelease notes.\n', stderr: '' };
            if (command === 'bun' && args.includes('publish')) {
              published.push(context.runId!);
              return { status: 0, stdout: JSON.stringify({ ok: true, published: true, tag: 'v0.2.5', assets: [] }), stderr: '' };
            }
            throw new Error(`unexpected publish command: ${command}`);
          }, root, undefined, root);
          return { exitCode: result.outcome === 'ok' ? 0 : 1, stdout: JSON.stringify(result) + '\n', stderr: '' };
        } finally {
          if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
          else process.env.ELANOUS_GRAPH_CONTEXT = prior;
        }
      }
      const fields = context.nodeId === 'version-release' || context.nodeId === 'cut-branch' ? { commit: 'a'.repeat(40) }
        : context.nodeId === 'gate' ? { introduced: [] }
        : context.nodeId === 'prepare' ? { out, commit: 'a'.repeat(40) }
        : context.nodeId === 'docs' ? { notes: join(root, 'notes.md'), branch: 'release-docs/0.2.5' }
        : context.nodeId === 'tui' ? { regress: { pass: 4, fail: 3,
          results: Array.from({ length: 7 }, (_, i) => ({ id: `R${i + 1}`, title: 'check', ok: i < 4, reason: 'measured' })) } } : {};
      return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', ...fields }) + '\n', stderr: '' };
    };
    const first = await runGraph(graph, { input: { version: '0.2.5', previousVersion: '0.2.4' }, deps: { root, runBash } });
    expect(first.status).toBe('awaiting-approval');
    expect(first.path.slice(-2)).toEqual(['auto-approve', 'approve-publish']);
    expect(first.pending?.nodeId).toBe('approve-publish');
    expect(published).toEqual([]);
    const auto = JSON.parse(String(first.nodes.find((node) => node.nodeId === 'auto-approve')?.output));
    expect(auto.tuiSubcheck).toMatchObject({ runId: first.runId, fail: 3, approvalRequired: true });
    const prior = process.env.ELANOUS_GRAPH_CONTEXT;
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ nodeId: 'publish', runId: first.runId,
      input: { version: '0.2.5', previousVersion: '0.2.4' },
      outputs: { 'auto-approve': auto, 'approve-publish': { outcome: 'approved', graphId: first.graphId,
        runId: first.runId, nodeId: 'approve-publish', decidedAt: new Date().toISOString() } } });
    try {
      expect(runPublish(() => { throw new Error('publish invoked before HITL'); }, root, undefined, root).outcome).toBe('fail');
    } finally {
      if (prior === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
      else process.env.ELANOUS_GRAPH_CONTEXT = prior;
    }
    decideGraphApproval(first.graphId, first.runId, 'approved', 'fixture-approver', root);
    const resumed = await runGraph(graph, { resumeRunId: first.runId, deps: { root, runBash } });
    expect(resumed.runId).toBe(first.runId);
    expect(published).toEqual([first.runId]);
    const approval = JSON.parse(String(resumed.nodes.find((node) => node.nodeId === 'approve-publish')?.output));
    expect(approval).toMatchObject({ outcome: 'approved', graphId: first.graphId, runId: first.runId, nodeId: 'approve-publish' });
    expect(approval.decidedAt).toBeString();
    const statePath = join(root, 'graph-runs', 'release-loop', `${first.runId}.json`);
    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as GraphRunState;
    expect(persisted.nodes.find((node) => node.nodeId === 'approve-publish')?.decidedAt).toBe(approval.decidedAt);
    const visit = persisted.path.indexOf('approve-publish') + 1;
    const claim = JSON.parse(readFileSync(`${statePath}.${visit}.decision.json`, 'utf8'));
    expect(claim).toMatchObject({ nodeId: 'approve-publish', decision: 'approved', decidedAt: approval.decidedAt });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('actual docs output reaches the real notes checker and B11 blocks approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-notes-wiring-'));
  const graph = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  const page = join(root, 'release/public/docs/guide.md');
  const commands: string[] = [];
  const approvals: string[] = [];
  try {
    mkdirSync(join(root, 'release/9.9.9'), { recursive: true });
    mkdirSync(join(root, 'release/public/docs/releases'), { recursive: true });
    mkdirSync(join(root, 'website'), { recursive: true });
    writeFileSync(join(root, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', in: [] }));
    writeFileSync(join(root, 'website/pages.json'), JSON.stringify({ pages: [] }));
    writeFileSync(page, '🟡 on main — next release');
    const state = await runGraph(graph, {
      input: { version: '9.9.9', previousVersion: '0.2.3' },
      deps: { root, log: (event) => { if (event === 'approval-pending') approvals.push(event); }, runBash: async (body, opts) => {
        commands.push(body);
        if (!body.includes('docs-node.ts') && !body.includes('announce-loop/check-node.ts')) {
          return { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass"}\n', stderr: '' };
        }
        if (body.includes('docs-node.ts')) {
          const nodeId = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId as string;
          if (nodeId !== 'docs') return { exitCode: 0, stdout: '{"outcome":"ok","verdict":"pass"}\n', stderr: '' };
          const run = spawnSync(process.execPath, [join(import.meta.dir, 'docs-node.ts'), '--version', '9.9.9', '--base', root, '--json'], {
            cwd: root, encoding: 'utf8', env: { ...opts.env, ELANOUS_GRAPH_CONTEXT: '', ELANOUS_STATE_DIR: root },
          });
          expect(run.status).toBe(0);
          writeFileSync(notes, `${readFileSync(notes, 'utf8')}내부 제목\n`);
          return { exitCode: run.status ?? 2, stdout: run.stdout, stderr: run.stderr };
        }
        const run = spawnSync(process.execPath, [join(import.meta.dir, '../announce-loop/check-node.ts'), '--json'], {
          cwd: root, encoding: 'utf8', env: { ...opts.env, ELANOUS_STATE_DIR: root },
        });
        return { exitCode: run.status ?? 2, stdout: run.stdout, stderr: run.stderr };
      } },
    });
    const docs = JSON.parse(String(state.nodes.find((node) => node.nodeId === 'docs')?.output));
    const checked = JSON.parse(String(state.nodes.find((node) => node.nodeId === 'notes-check')?.output));
    expect(docs).toMatchObject({ outcome: 'ok', notes, flipped: [page] });
    expect(checked).toMatchObject({ ok: false, outcome: 'fail', checked: { files: 2 }, findings: [{ rule: 'B11', file: notes, text: '내부 제목' }] });
    expect(state.status).toBe('failed');
    expect(state.path.slice(-7)).toEqual(['docs', 'known-issues', 'notes-check', 'notes-repair', 'notes-recheck', 'traffic-failed-restore', 'failed']);
    expect(state.pending).toBeUndefined();
    expect(approvals).toEqual([]);
    expect(commands.some((command) => command.includes('publish-node.ts'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('RELEASE-GRAPH-SELFHEAL: TDD 무대: 같은 production graph runner를 통과하는 mock', () => {
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const fullPassPath = ['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch', 'receipt-audit', 'traffic-gate-passed',
    'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve', 'publish',
    'npm-publish', 'release-published-event', 'traffic-npm-published', 'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-assets-upload', 'desktop-feed-release', 'release-outside-update-check', 'traffic-verify-complete', 'pwa-formal-update', 'vault-note', 'release-story', 'ops-upgrade', 'release-showcase', 'desktop-win-verdict', 'done'];

  function loadGraph() {
    const raw = yaml(readFileSync(graphPath, 'utf8')) as {
      nodes: Array<{ id: string; type: string; recipe?: string; max_visits: number }>;
      edges: Array<{ from: string; map: Record<string, string> }>;
    };
    // The assertions use the previous names; the values still come from the actual graph.
    return { ...raw, nodes: raw.nodes.map((node) => ({ ...node, node_id: node.id, kind: node.type })) };
  }

  // Mock fixture on the production graph runner: check-node outcomes in call order (notes-check, then notes-recheck),
  // repair outcomes in call order (notes-repair). Every other node reports ok.
  function notesFixture(checks: Array<'ok' | 'fail' | 'error'>, repairs: Array<'ok' | 'fail' | 'error'> = ['ok']) {
    const commands: string[] = [];
    let checkIndex = 0;
    let repairIndex = 0;
    const runBash = async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
      commands.push(body);
      const nodeId = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId as string;
      let outcome: 'ok' | 'fail' | 'error' = 'ok';
      if (nodeId === 'notes-check' || nodeId === 'notes-recheck') outcome = checks[checkIndex++] ?? 'ok';
      else if (nodeId === 'notes-repair') outcome = repairs[repairIndex++] ?? 'ok';
      return { exitCode: outcome === 'ok' ? 0 : outcome === 'fail' ? 1 : 2,
        stdout: JSON.stringify({ outcome, verdict: outcome === 'ok' ? 'pass' : 'fail', summary: `fixture ${nodeId}` }), stderr: '' };
    };
    return { commands, runBash };
  }

  test('notes-check fail/error 간선은 notes-repair로 가고 repair는 notes-recheck로 되돌린다 (간선·노드 순서)', () => {
    const graph = loadGraph();
    expect(graph.edges.find((edge) => edge.from === 'notes-check')?.map).toEqual({ ok: 'auto-approve', fail: 'notes-repair', error: 'notes-repair' });
    const repairMap = graph.edges.find((edge) => edge.from === 'notes-repair')?.map;
    expect(repairMap).toEqual({ ok: 'notes-recheck', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
    const recheckMap = graph.edges.find((edge) => edge.from === 'notes-recheck')?.map;
    expect(recheckMap).toEqual({ ok: 'auto-approve', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
    expect(Object.values(repairMap ?? {})).not.toContain('publish');
    expect(Object.values(recheckMap ?? {})).not.toContain('publish');
    expect(graph.nodes.find((node) => node.id === 'notes-repair')).toMatchObject({ type: 'agent', recipe: 'cmd:docs', max_visits: 1 });
    expect(graph.nodes.find((node) => node.id === 'notes-recheck')).toMatchObject({ type: 'gate', recipe: 'cmd:notes-check', max_visits: 1 });
  });

  test('notes-check fail fixture는 repair 노드 뒤 notes-check로 재진입한다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-selfheal-recover-'));
    try {
      const { commands, runBash } = notesFixture(['fail', 'ok'], ['ok']);
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash } });
      expect(state.status).toBe('done');
      const notesCheckIndex = fullPassPath.indexOf('notes-check');
      expect(state.path).toEqual([...fullPassPath.slice(0, notesCheckIndex + 1), 'notes-repair', 'notes-recheck', ...fullPassPath.slice(notesCheckIndex + 1)]);
      expect(commands.filter((body) => body.includes('announce-loop/check-node.ts'))).toHaveLength(2);
      expect(state.nodes.filter((node) => node.nodeId === 'notes-repair')).toHaveLength(1);
      expect(state.nodes.filter((node) => node.nodeId === 'notes-recheck')).toHaveLength(1);
      expect(commands.some((body) => body.includes('publish-node.ts'))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('notes-check error fixture도 repair로 재진입한다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-selfheal-error-'));
    try {
      const { runBash } = notesFixture(['error', 'ok'], ['ok']);
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash } });
      expect(state.status).toBe('done');
      const repairedAt = state.path.indexOf('notes-repair');
      expect(state.path.slice(repairedAt - 1, repairedAt + 2)).toEqual(['notes-check', 'notes-repair', 'notes-recheck']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('repair 실패 fixture는 publish에 도달하지 않는다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-selfheal-repair-fail-'));
    try {
      const { commands, runBash } = notesFixture(['fail'], ['fail']);
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash } });
      expect(state.status).toBe('failed');
      expect(state.path.slice(-4)).toEqual(['notes-check', 'notes-repair', 'traffic-failed-restore', 'failed']);
      expect(state.path).not.toContain('publish');
      expect(state.path).not.toContain('auto-approve');
      expect(commands.at(-2)).toContain('docs-node.ts');
      expect(commands.at(-1)).toContain('traffic-node.ts traffic-failed-restore');
      expect(commands.some((body) => body.includes('publish-node.ts'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('재검 실패 fixture는 publish에 도달하지 않는다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-selfheal-recheck-fail-'));
    try {
      const { commands, runBash } = notesFixture(['fail', 'fail'], ['ok']);
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash } });
      expect(state.status).toBe('failed');
      expect(state.path.slice(-5)).toEqual(['notes-check', 'notes-repair', 'notes-recheck', 'traffic-failed-restore', 'failed']);
      expect(state.path).not.toContain('publish');
      expect(commands.filter((body) => body.includes('announce-loop/check-node.ts'))).toHaveLength(2);
      expect(commands.some((body) => body.includes('publish-node.ts'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('기존 notes-check 성공 경로도 보존한다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-selfheal-success-'));
    try {
      const { commands, runBash } = notesFixture(['ok']);
      const state = await runGraph(graphPath, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash } });
      expect(state.status).toBe('done');
      expect(state.path).toEqual(fullPassPath);
      expect(state.path).not.toContain('notes-repair');
      expect(state.path).not.toContain('notes-recheck');
      expect(commands.filter((body) => body.includes('announce-loop/check-node.ts'))).toHaveLength(1);
      expect(commands.some((body) => body.includes('publish-node.ts'))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('approval resumes through publish, docs land, verify and dev bump with fake runner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-'));
  const graph = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const commands: string[] = [];
  const fake = async (body: string) => {
    commands.push(body);
    const node = body.includes('version-node.ts release') ? 'version-release' : body.includes('prepare-node.ts') ? 'prepare'
      : body.includes('docs-node.ts') ? 'docs' : body.includes('publish-node.ts') ? 'publish' : 'other';
    const fields = node === 'version-release' ? { commit: 'a'.repeat(40) } : node === 'prepare'
      ? { commit: 'a'.repeat(40), candidate: join(root, 'elanous.tgz'), out: join(root, 'prepared') }
      : node === 'docs' ? { branch: 'release-docs/9.9.9', worktree: join(root, 'docs-tree') }
      : node === 'publish' ? { tag: 'v9.9.9' } : {};
    return { exitCode: body.includes('auto-approve-node.ts') ? 1 : 0, stdout: JSON.stringify({ outcome: body.includes('auto-approve-node.ts') ? 'fail' : 'ok', verdict: body.includes('auto-approve-node.ts') ? 'fail' : 'pass', summary: node, ...fields }) + '\n', stderr: '' };
  };
  try {
    const first = await runGraph(graph, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps: { root, runBash: fake } });
    expect(first.status).toBe('awaiting-approval');
    // Source: the regression suite adds one command to the existing preapproval release path; traffic-prep is the entry command.
    // Source: the release-loop graph includes the serial release-outside-update-check before traffic verification.
    expect(commands).toHaveLength(26);
    decideGraphApproval(first.graphId, first.runId, 'approved', 'fake-approver', root);
    const resumed = await runGraph(graph, { resumeRunId: first.runId, deps: { root, runBash: fake } });
    expect(resumed.status).toBe('done');
    expect(resumed.path.slice(-19)).toEqual(['publish', 'npm-publish', 'release-published-event', 'traffic-npm-published', 'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-assets-upload', 'desktop-feed-release', 'release-outside-update-check', 'traffic-verify-complete', 'pwa-formal-update', 'vault-note', 'release-story', 'ops-upgrade', 'release-showcase', 'desktop-win-verdict', 'done']);
    // Source: the release-loop route adds the outside update check and Showcase/Windows verdict commands after the existing path.
    expect(commands).toHaveLength(44);
    expect(commands.at(-2)).toContain("release-showcase.ts");
    expect(commands.some((command) => command.includes('publish-node.ts'))).toBe(true);
    expect(commands.some((command) => command.includes('npm-publish-node.ts'))).toBe(true);
    expect(commands.some((command) => command.includes('version-node.ts dev-bump'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

