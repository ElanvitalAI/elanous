// HETERO-M1-WORKGRAPH-RUNTIME — the work-graph pick, argv, run end and the body handoff (full · partial · none).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHeteroBodyContract } from '../kit/hetero-body/contract.js';
import { fillWorkGraphArgv, parseWorkGraphRunEnd, pickWorkGraph, receiveHandoff, workGraphInput, writeBodyHandoff } from './child-work-graph.js';

const c = loadHeteroBodyContract();

test('pick: completion wins · missing file falls back to the default composition · code and unknown are refused', () => {
  const has = new Set(['/r/graphs/work/research-report.yaml', '/r/graphs/work/run-research.yaml']);
  const fb = (k: string) => (k === 'content' ? 'graphs/work/run-research.yaml' : null);
  expect(pickWorkGraph(c, { completion: 'research-report', deliverable: 'document' }, '/r', fb, (p) => has.has(p)))
    .toEqual({ ok: true, completion: 'research-report', path: 'graphs/work/research-report.yaml', fellBackFrom: null });
  expect(pickWorkGraph(c, { deliverable: 'document' }, '/r', fb, (p) => has.has(p)))
    .toEqual({ ok: true, completion: 'content', path: 'graphs/work/run-research.yaml', fellBackFrom: 'graphs/work/content.yaml' });
  expect(pickWorkGraph(c, { completion: 'code-pr' }, '/r', fb, () => true).ok).toBe(false);
  expect(pickWorkGraph(c, { deliverable: 'hologram' }, '/r', fb, () => true).ok).toBe(false);
});

test('argv: {work_graph} and {work_input} filled · no {work_input} slot is refused', () => {
  const input = workGraphInput('goal', { workdir: '/w', artifacts: '/a', goalFile: '/g', handoffIn: null });
  expect(fillWorkGraphArgv(['eln', 'graph', 'run', '{work_graph}', '--input', '{work_input}'], '/r/g.yaml', input))
    .toEqual(['eln', 'graph', 'run', '/r/g.yaml', '--input', input]);
  expect(JSON.parse(input)).toEqual({ ask: 'goal', context: { workdir: '/w', artifacts: '/a', goal_file: '/g' }, prior: {} });
  expect(() => fillWorkGraphArgv(['eln', 'graph', 'run', '{work_graph}'], '/g', input)).toThrow('{work_input}');
});

test('run end: the last run-state JSON line · stage = last node', () => {
  const end = parseWorkGraphRunEnd(`noise\n${JSON.stringify({ graphId: 'g', runId: 'r1', status: 'failed', path: ['make-doc', 'failed'], reason: 'x' })}\n`);
  expect(end).toMatchObject({ stage: 'failed', ok: false, runId: 'r1', graphRunId: 'r1', detail: 'x' });
  expect(parseWorkGraphRunEnd('nothing').stage).toBeNull();
});

test('handoff: done → full and ready · timeout → partial (rework) · supervisor stop and blocked → none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'work-graph-handoff-'));
  try {
    const art = join(dir, 'artifacts'); mkdirSync(art);
    writeFileSync(join(art, 'a.md'), 'A');
    const done = writeBodyHandoff(c, { artifactsDir: art, node: 'n1', endState: 'done', stopReason: null });
    expect(done.manifestPath).not.toBeNull();
    expect(receiveHandoff(c, done.manifestPath!).outcome).toBe('ready');
    // the second handoff never lists the first one's files
    const t = writeBodyHandoff(c, { artifactsDir: art, node: 'n2', endState: 'blocked', stopReason: 'goal timeout: 30 min' });
    expect(t.line).toContain('partial');
    const r = receiveHandoff(c, t.manifestPath!);
    expect(r.outcome).toBe(c.salvage.partialOutcome);
    expect(r.reasons[0]).toContain('goal timeout');
    expect(writeBodyHandoff(c, { artifactsDir: art, node: 'n3', endState: 'blocked', stopReason: 'supervisor stop: abort' }).manifestPath).toBeNull();
    expect(writeBodyHandoff(c, { artifactsDir: art, node: 'n4', endState: 'blocked', stopReason: null }).manifestPath).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
