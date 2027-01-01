import { expect, test } from 'bun:test';
import { landedFiles, makeGreenChunk, measureCommittedPiece, sampleCells, storedParts, wholeCommit } from './green-chunk.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentHashes, rowTextHash, writeUndoStore } from '../undo-records/store.js';
import { lockedHash, type LockedCell } from './green-measure.js';

test('the commit selects a stable, order-independent sample without duplicates', () => {
  const cells = Array.from({ length: 30 }, (_, i) => `cell-${i}`);
  const first = sampleCells('a'.repeat(40), cells, 5);
  expect(first).toHaveLength(5);
  expect(sampleCells('a'.repeat(40), [...cells].reverse(), 5)).toEqual(first);
  expect(sampleCells('a'.repeat(40), [...cells, ...cells], 5)).toEqual(first);
  expect(sampleCells('b'.repeat(40), cells, 5)).not.toEqual(first);
  expect(() => sampleCells('HEAD', cells, 5)).toThrow();
  expect(() => sampleCells('a'.repeat(40), cells, 0)).toThrow();
});

test('landed files come from squash commits named by the evidence on the start history', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-landed-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/a.ts'), 'one\n'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'src/a.ts'), 'two\n'); writeFileSync(join(root, 'src/a.test.ts'), 'test\n'); git('add', '.'); git('commit', '-qm', 'change (#101)');
    const landed = git('rev-parse', 'HEAD');
    expect(landedFiles(root, landed, 'landed #101')).toEqual({ commits: [landed], files: ['src/a.ts'] });
    expect(landedFiles(root, base, 'landed #101')).toBeNull();
    expect(landedFiles(root, landed, 'landed #101, closed #102')).toEqual({ commits: [landed], files: ['src/a.ts'] });
    expect(landedFiles(root, landed, 'closed #102')).toBeNull();
    expect(landedFiles(root, landed, 'no number')).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a chunk uses landed history and excludes busy and unknown cells', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-chunk-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/a.ts'), 'one\n'); git('add', '.'); git('commit', '-qm', 'base');
    writeFileSync(join(root, 'src/a.ts'), 'two\n'); git('add', '.'); git('commit', '-qm', 'change (#101)'); const base = git('rev-parse', 'HEAD');
    const cell: LockedCell = { cell: 'A', rows: [['R', 'A row']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'event', expect: 'expect' }], written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' };
    cell.sha256 = lockedHash(cell); const other = { ...cell, cell: 'B', sha256: '' }; other.sha256 = lockedHash(other);
    const made = makeGreenChunk({ repo: root, stateRoot: join(root, 'state'), base, batch: 'batch', captain: 'captain', places: 2, names: ['A', 'B', 'busy', 'unknown'], busy: ['busy'], locked: [cell, other], evidenceOf: name => name === 'A' || name === 'B' ? 'landed #101' : undefined });
    expect(made.chunk.envelopes).toHaveLength(1);
    expect(made.chunk.envelopes[0]?.measurement?.locked.map(c => c.cell)).toEqual(['A', 'B']);
    expect(made.chunk.envelopes[0]?.measurement?.patches.A).toHaveLength(1); expect(made.chunk.envelopes[0]?.measurement?.patches.B).toEqual(made.chunk.envelopes[0]?.measurement?.patches.A);
    expect(made.omitted).toEqual([{ cell: 'busy', reason: 'being measured' }, { cell: 'unknown', reason: 'missing locked row' }]);
    writeFileSync(join(root, 'chunk.json'), JSON.stringify(made.chunk));
    expect(made.chunk.envelopes[0]?.measurement).toBeDefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a cell no envelope may carry is left out alone, and a patch that may not travel is only left away', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-fit-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  const locked = (cell: string, text: string, parts: Partial<LockedCell['parts'][number]>[]): LockedCell => {
    const c: LockedCell = { cell, rows: [['R', text]], parts: parts.map((p, n) => ({ row: 'R', part: `P${n}`, kind: 'promise', event: 'event', expect: 'expect', ...p })), written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' };
    return { ...c, sha256: lockedHash(c) };
  };
  try {
    const address = ['10', '1', '2', '3'].join('.');
    git('init', '-q'); mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/a.ts'), `const at = '${address}';\n`); git('add', '.'); git('commit', '-qm', 'base');
    writeFileSync(join(root, 'src/a.ts'), 'const at = read();\n'); git('add', '.'); git('commit', '-qm', 'change (#101)'); const base = git('rev-parse', 'HEAD');
    const cells = [locked('GOOD', 'text', [{}, { kind: 'incident', event: '', expect: '' }]), locked('BLANK', 'text', [{ expect: '' }]), locked('ADDRESS', `asks ${address}`, [{}]), locked('TWICE', 'text', [{}, { part: 'P0' }]), locked('NOTHING', 'text', [{ kind: 'not-product' }])];
    const made = makeGreenChunk({ repo: root, stateRoot: join(root, 'state'), base, batch: 'batch', captain: 'captain', places: 1, names: cells.map(c => c.cell), busy: [], locked: cells, evidenceOf: () => 'landed #101' });
    expect(made.chunk.envelopes.map(e => e.measurement!.locked.map(c => c.cell))).toEqual([['GOOD']]);
    expect(made.chunk.envelopes[0]!.measurement!.patches).toEqual({ GOOD: [] });
    expect(made.omitted.map(o => o.cell).sort()).toEqual(['ADDRESS', 'BLANK', 'NOTHING', 'TWICE']);
    expect(made.omitted.find(o => o.cell === 'ADDRESS')!.reason).toContain('contains a server or address');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('whole-cell commit excludes other scenes and filters its proposal', () => {
  const repo = mkdtempSync(join(tmpdir(), 'grid-whole-test-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    mkdirSync(join(repo, 'src/ux-sim/sim-world/demo'), { recursive: true });
    writeFileSync(join(repo, 'src/ux-sim/sim-world/demo/a.ts'), 'a'); writeFileSync(join(repo, 'src/ux-sim/sim-world/demo/b.ts'), 'b');
    const rows = ['a', 'b'].map(cell => ({ cell, row: 'R', text: cell, scene: `demo/${cell}`, parts: [{ text: 'P', patch: 'patch' }] }));
    writeFileSync(join(repo, 'src/ux-sim/green-measure-proposal.json'), JSON.stringify({ rows, missing: [] })); git('add', '.'); git('commit', '-qm', 'body'); const head = git('rev-parse', 'HEAD');
    const filtered = wholeCommit(repo, base, head, rows, ['a']);
    expect(git('diff', '--name-only', base, filtered).split('\n')).toEqual(['src/ux-sim/sim-world/demo/a.ts']);
    expect(wholeCommit(repo, base, base, rows, ['a'])).not.toBe(wholeCommit(repo, base, base, rows, ['b']));   // two pieces without a new file are two commits
    expect(() => wholeCommit(repo, base, head, [rows[0]!, { ...rows[1]!, scene: 'demo/a' }], ['a'])).toThrow('share a scene');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('the files of a scene in small letters, as `eln sim new` writes them, belong to the piece', () => {
  const repo = mkdtempSync(join(tmpdir(), 'grid-small-letters-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const c: LockedCell = { cell: 'A', rows: [['R', 'Row']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'e', expect: 'x' }], written_by: 'a', second_reader: 'b', at: 'now', sha256: '' }; c.sha256 = lockedHash(c);
    const files = ['sim-world/demo/my-scene.sim.test.ts', 'sim-world/demo/my-scene.ts', 'worlds/expect/demo/my-scene.json', 'worlds/packs/demo/my-scene.yaml'].map(f => `src/ux-sim/${f}`);
    for (const f of files) { mkdirSync(join(repo, f, '..'), { recursive: true }); writeFileSync(join(repo, f), 'x'); }
    const rows = [{ cell: 'A', row: 'R', text: 'Row', scene: 'demo/MY-SCENE', parts: [{ text: 'P', patch: 'patch' }] }];
    const propose = () => { writeFileSync(join(repo, 'src/ux-sim/green-measure-proposal.json'), JSON.stringify({ rows, missing: [] })); git('add', '.'); git('commit', '-qm', 'body'); return git('rev-parse', 'HEAD'); };
    const measure = (head: string) => () => measureCommittedPiece(repo, join(repo, 'state'), base, head, { locked: [c], patches: {}, stored: [] }, { run: () => ({ status: 'error' as const, firstRedLine: '', runId: '', numbers: {} }) });
    const head = propose();
    expect(measure(head)).not.toThrow('outside its scenes');
    expect(git('diff', '--name-only', base, wholeCommit(repo, base, head, rows, ['A'])).split('\n')).toEqual(files);
    writeFileSync(join(repo, 'src/ux-sim/sim-world/demo/other-scene.ts'), 'x');
    expect(measure(propose())).toThrow('outside its scenes');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('measurement reads the committed proposal and rejects product changes', () => {
  const repo = mkdtempSync(join(tmpdir(), 'grid-commit-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); mkdirSync(join(repo, 'src/ux-sim'), { recursive: true }); writeFileSync(join(repo, 'src/a.ts'), 'one\n'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const c: LockedCell = { cell: 'A', rows: [['R', 'Row']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'e', expect: 'x' }], written_by: 'a', second_reader: 'b', at: 'now', sha256: '' }; c.sha256 = lockedHash(c);
    const spec = { locked: [c], patches: {}, stored: [] }, ports = { run: () => ({ status: 'error' as const, firstRedLine: '', runId: '', numbers: {} }) };
    const file = join(repo, 'src/ux-sim/green-measure-proposal.json');
    writeFileSync(file, JSON.stringify({ rows: [], missing: [{ cell: 'A', row: 'R', part: 'P', reason: 'not found' }] })); git('add', '.'); git('commit', '-qm', 'proposal'); const head = git('rev-parse', 'HEAD');
    writeFileSync(file, 'not JSON'); // the working tree is not the evidence
    expect(measureCommittedPiece(repo, join(repo, 'state'), base, head, spec, ports).left[0]?.reason).toBe('not found');
    const scene = join(repo, 'src/ux-sim/sim-world/demo/a.ts'); mkdirSync(join(repo, 'src/ux-sim/sim-world/demo'), { recursive: true }); symlinkSync('../../green-measure-proposal.json', scene);
    writeFileSync(file, JSON.stringify({ rows: [{ cell: 'A', row: 'R', text: 'Row', scene: 'demo/a', parts: [{ text: 'P', patch: 'patch' }] }], missing: [] }));
    git('add', 'src/ux-sim'); git('commit', '-qm', 'symlink');
    expect(() => measureCommittedPiece(repo, join(repo, 'state'), base, git('rev-parse', 'HEAD'), spec, ports)).toThrow('not regular');
    writeFileSync(join(repo, 'src/a.ts'), 'two\n'); git('add', 'src/a.ts'); git('commit', '-qm', 'product');
    expect(() => measureCommittedPiece(repo, join(repo, 'state'), base, git('rev-parse', 'HEAD'), spec, ports)).toThrow('product');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('stored parts require authenticated records and matching committed content', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-stored-')), repo = join(root, 'repo'), state = join(root, 'state');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  const put = (path: string, body: string) => { const file = join(repo, path); mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true }); writeFileSync(file, body); };
  try {
    mkdirSync(repo); git('init', '-q');
    put('src/a.ts', 'export const n = 1;\n');
    put('src/ux-sim/scenes/a.ts', 'export const scene = 1;\n');
    put('src/ux-sim/worlds/packs/demo/a.yaml', 'scenarios:\n  - id: a\n    module: src/ux-sim/scenes/a.ts\n');
    git('add', '.'); git('commit', '-qm', 'base');
    put('src/a.ts', 'export const n = 2;\n'); git('add', '.'); git('commit', '-qm', 'change (#101)'); const base = git('rev-parse', 'HEAD');
    const cell: LockedCell = { cell: 'A', rows: [['R', 'Row text']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'event', expect: 'expect' }], written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' };
    cell.sha256 = lockedHash(cell);
    const record = { cell: 'A', row: 'R', part: 'P', rowHash: rowTextHash('Row text'), scene: 'demo/a', ...currentHashes(repo, base, 'demo/a', ['src/a.ts']), commit: base, patch: 'patch', firstRedLine: 'red line', greenSeeds: [1, 2, 3, 4, 5], without: 'red' as const, server: 'worker', time: 'now' };
    expect(storedParts(repo, state, base, [cell])).toEqual([]);
    writeUndoStore(state, [], [record]);
    expect(storedParts(repo, state, base, [cell])).toEqual([{ cell: 'A', row: 'R', part: 'P', without: 'red' }]);
    writeUndoStore(state, [], [{ ...record, without: 'green' }, { ...record, firstRedLine: '' }, { ...record, firstRedLine: '   \t ' }, { ...record, greenSeeds: [1, 2, 3, 4, 5, 6] }]);
    expect(storedParts(repo, state, base, [cell])).toEqual([{ cell: 'A', row: 'R', part: 'P', without: 'green' }]);
    const chunk = makeGreenChunk({ repo, stateRoot: state, base, batch: 'batch', captain: 'captain', places: 1, names: ['A'], busy: [], locked: [cell], evidenceOf: () => 'landed #101' });
    expect(chunk.chunk.envelopes).toEqual([]);
    expect(chunk.omitted).toEqual([{ cell: 'A', reason: 'already measured: 0 red, 1 not red' }]);
    const invalidState = join(root, 'invalid-only');
    writeUndoStore(invalidState, [], [{ ...record, firstRedLine: '   ' }, { ...record, greenSeeds: [1, 2, 3, 4, 5, 6] }]);
    expect(storedParts(repo, invalidState, base, [cell])).toEqual([]);
    expect(storedParts(repo, state, base, [{ ...cell, rows: [['R', 'Different']] }])).toEqual([]);
    put('src/a.ts', 'export const n = 3;\n'); git('add', '.'); git('commit', '-qm', 'product changed');
    expect(storedParts(repo, state, git('rev-parse', 'HEAD'), [cell])).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
