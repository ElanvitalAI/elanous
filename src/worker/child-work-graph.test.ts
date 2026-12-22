// HETERO-M1-WORKGRAPH-RUNTIME — the work-graph pick, argv, run end and the body handoff (full · partial · none).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHeteroBodyContract } from '../kit/hetero-body/contract.js';
import { bodyArtifactFiles, fillWorkGraphArgv, judgeBodyEnd, normalizeEnvelopePaths, parseWorkGraphRunEnd, pickWorkGraph, receiveHandoff, verbUnitInput, workGraphInput, writeBodyHandoff, writeVerbUnitReceipt } from './child-work-graph.js';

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

// CHILD-HARNESS-VERB-UNITS
test('pick: a verb walks its one unit · with a completion, unknown or missing it is refused', () => {
  const unit = { verb: 'research', path: '/r/graphs/units/verbs/research.yaml', inputs: ['ask'] };
  const of = (v: string) => (v === 'research' ? unit : null);
  expect(pickWorkGraph(c, { verb: 'research', deliverable: 'document' }, '/r', () => null, () => true, of))
    .toEqual({ ok: true, completion: 'verb:research', path: unit.path, fellBackFrom: null, verb: unit });
  expect(pickWorkGraph(c, { verb: 'research', completion: 'content' }, '/r', () => null, () => true, of)).toMatchObject({ ok: false });
  expect(pickWorkGraph(c, { verb: 'dance' }, '/r', () => null, () => true, of)).toMatchObject({ ok: false });
  expect(pickWorkGraph(c, { verb: 'research' }, '/r', () => null, () => false, of)).toMatchObject({ ok: false });
  expect(JSON.parse(verbUnitInput(JSON.stringify({ ask: 'q', context: {}, prior: {} }), ['ask']))).toEqual({ ask: 'q' });
});

test('verb receipt: the last node answer with a result is filed with its envelope · none → nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-receipt-'));
  try {
    mkdirSync(join(root, 'state', 'graph-runs', 'verb-execute'), { recursive: true });
    writeFileSync(join(root, 'state', 'graph-runs', 'verb-execute', 'r1.json'), JSON.stringify({ graphId: 'verb-execute', runId: 'r1', status: 'done', nodes: [
      { nodeId: 'execute', ok: true, output: '{"outcome":"done","result":{"changed":true},"evidence":{"cli":"x"},"undo":{"argv":["a"]}}' },
      { nodeId: 'done', ok: true },
    ] }));
    const art = join(root, 'art');
    expect(writeVerbUnitReceipt({ bodyId: 'worker', artifactsDir: art, stateRoot: join(root, 'state'), graphId: 'verb-execute', graphRunId: 'r1', verb: 'execute' })).toBe('verb.execute.json');
    expect(JSON.parse(readFileSync(join(art, 'verb.execute.json'), 'utf8'))).toMatchObject({ verb: 'execute', runId: 'r1', node: 'execute', body: { kind: 'child-harness', id: 'worker' }, actualBrain: null, result: { changed: true }, undo: { argv: ['a'] } });
    expect(JSON.parse(readFileSync(join(art, 'verb.execute.artifact.json'), 'utf8'))).toMatchObject({ id: 'verb.execute', path: 'verb.execute.json' });
    expect(writeVerbUnitReceipt({ bodyId: 'worker', artifactsDir: art, stateRoot: join(root, 'state'), graphId: 'verb-execute', graphRunId: 'nope', verb: 'execute' })).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('argv: {work_graph} and {work_input} filled · no {work_input} slot is refused', () => {
  const input = workGraphInput('goal', { workdir: '/w', artifacts: '/a', goalFile: '/g', handoffIn: null });
  expect(fillWorkGraphArgv(['eln', 'graph', 'run', '{work_graph}', '--input', '{work_input}'], '/r/g.yaml', input))
    .toEqual(['eln', 'graph', 'run', '/r/g.yaml', '--input', input]);
  expect(JSON.parse(input)).toEqual({ ask: 'goal', context: { workdir: '/w', artifacts: '/a', goal_file: '/g' }, prior: {} });
  expect(() => fillWorkGraphArgv(['eln', 'graph', 'run', '{work_graph}'], '/g', input)).toThrow('{work_input}');
  expect(() => fillWorkGraphArgv(['eln', 'graph', 'run', '--input', '{work_input}'], '/g', input)).toThrow('{work_graph}');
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
    writeFileSync(join(art, 'body.doc.artifact.json'), JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id: 'body.doc', kind: 'doc', title: 'A', path: 'a.md',
      producedBy: { elan: 'test', template: 'work-graph', role: 'writer' }, version: 1, facts: {},
    }));
    const done = writeBodyHandoff(c, { artifactsDir: art, node: 'n1', endState: 'done', stopReason: null });
    expect(done.manifestPath).not.toBeNull();
    expect(receiveHandoff(c, done.reference!).outcome).toBe('ready');
    // the second handoff never lists the first one's files
    const t = writeBodyHandoff(c, { artifactsDir: art, node: 'n2', endState: 'blocked', stopReason: 'goal timeout: 30 min' });
    expect(t.line).toContain('partial');
    const r = receiveHandoff(c, t.reference!);
    expect(r.outcome).toBe(c.salvage.partialOutcome);
    expect(r.reasons[0]).toContain('goal timeout');
    expect(writeBodyHandoff(c, { artifactsDir: art, node: 'n3', endState: 'blocked', stopReason: 'supervisor stop: abort' }).manifestPath).toBeNull();
    expect(writeBodyHandoff(c, { artifactsDir: art, node: 'n4', endState: 'blocked', stopReason: null }).manifestPath).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('handoff review fixes: excluded state dirs · symlink and unreadable dir refused · done without handoff = blocked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'work-graph-handoff-fix-'));
  try {
    const art = join(dir, 'artifacts'); mkdirSync(join(art, '.elanous', 'debug'), { recursive: true });
    writeFileSync(join(art, 'a.md'), 'A');
    writeFileSync(join(art, '.elanous', 'debug', 'run.log'), 'L');
    expect(bodyArtifactFiles(art, 'handoff', ['.elanous'])).toEqual(['a.md']);
    writeFileSync(join(dir, 'secret'), 'S');
    symlinkSync(join(dir, 'secret'), join(art, 'leak.md'));
    expect(() => bodyArtifactFiles(art, 'handoff', ['.elanous'])).toThrow('symbolic link');
    const h = writeBodyHandoff(c, { artifactsDir: art, node: 'n1', endState: 'done', stopReason: null, exclude: ['.elanous'] });
    expect(h.manifestPath).toBeNull();
    expect(h.line).toContain('handoff failed');
    const end = judgeBodyEnd({ state: 'done', turns: 1, sessionId: null, reply: 'ok', reason: 'r' }, h);
    expect(end.state).toBe('blocked');
    rmSync(join(art, 'leak.md'));
    const empty = mkdtempSync(join(dir, 'empty-'));
    const e = writeBodyHandoff(c, { artifactsDir: empty, node: 'n0', endState: 'done', stopReason: null });
    // an empty complete handoff is refused at write time (hetero-body@1 needs an artifact envelope) → a «done» body is blocked
    expect(e.reference).toBeNull();
    expect(judgeBodyEnd({ state: 'done', turns: 1, sessionId: null, reply: '', reason: 'r' }, e).state).toBe('blocked');
    expect(judgeBodyEnd({ state: 'done', turns: 1, sessionId: null, reply: '', reason: 'r' }, { line: 'handoff x', manifestPath: '/m', reference: null }).state).toBe('done');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ELAN-ENVELOPE-PATH-NORMALIZE: an Elan envelope with an absolute path to its own artifacts dir hands off (12-06 lecture-prep outline body)', () => {
  const c = loadHeteroBodyContract();
  const dir = mkdtempSync(join(tmpdir(), 'envelope-path-'));
  try {
    const art = join(dir, 'artifacts'); mkdirSync(art, { recursive: true });
    writeFileSync(join(art, 'lecture-outline.md'), '# 강의 개요\n');
    const env = (path: string) => JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'lecture.outline', kind: 'doc', title: '강의 개요', path,
      producedBy: { elan: 'elan-lecture-outliner-7', template: 'lecture-outliner', role: 'outline' }, version: 1, facts: { lecture_date: '2027-01-04' } });
    // 출처: the run-4 envelope (12-06 18:03) — the model wrote the absolute path of the file it handed back
    writeFileSync(join(art, 'lecture.outline.artifact.json'), env(join(art, 'lecture-outline.md')));
    const h = writeBodyHandoff(c, { artifactsDir: art, node: 'cap-1', endState: 'done', stopReason: null });
    expect(h.manifestPath).not.toBeNull();
    expect(h.line).toContain('envelope path made relative: lecture.outline.artifact.json');
    expect(JSON.parse(readFileSync(join(art, 'lecture.outline.artifact.json'), 'utf8')).path).toBe('lecture-outline.md');
    // a path to the work dir copy is matched by its name in the artifacts dir · a path to nothing here is left for the handoff to refuse
    mkdirSync(join(dir, 'work'), { recursive: true });
    writeFileSync(join(dir, 'work', 'lecture-outline.md'), '# 강의 개요\n');
    writeFileSync(join(art, 'lecture.outline.artifact.json'), env(join(dir, 'work', 'lecture-outline.md')));
    expect(normalizeEnvelopePaths(art)).toEqual(['lecture.outline.artifact.json']);
    // a different file that only shares the name is never substituted
    writeFileSync(join(dir, 'work', 'lecture-outline.md'), '# another outline\n');
    writeFileSync(join(art, 'lecture.outline.artifact.json'), env(join(dir, 'work', 'lecture-outline.md')));
    expect(normalizeEnvelopePaths(art)).toEqual([]);
    writeFileSync(join(art, 'lecture.outline.artifact.json'), env('/etc/passwd-not-here.md'));
    expect(normalizeEnvelopePaths(art)).toEqual([]);
    // an envelope that is a link to a file outside is never followed or rewritten
    const outside = join(dir, 'outside.json');
    writeFileSync(outside, env(join(art, 'lecture-outline.md')));
    rmSync(join(art, 'lecture.outline.artifact.json'));
    symlinkSync(outside, join(art, 'lecture.outline.artifact.json'));
    expect(normalizeEnvelopePaths(art)).toEqual([]);
    expect(JSON.parse(readFileSync(outside, 'utf8')).path).toBe(join(art, 'lecture-outline.md'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
