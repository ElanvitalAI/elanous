import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  doorFor, handoffPaths, loadHeteroBodyContract, parseHeteroBodyContract, salvageWritesHandoff, verifyHandoffManifest, workGraphFor, writeHandoffManifest,
  HETERO_BODY_CONTRACT_PATH,
} from './contract.js';

import { HandoffDirectory } from './directory.js';

const c = loadHeteroBodyContract();
const hash = (data: string) => createHash('sha256').update(data).digest('hex');

function maker() {
  const root = mkdtempSync(join(tmpdir(), 'hetero-body-'));
  const src = join(root, 'maker');
  mkdirSync(join(src, 'out'), { recursive: true });
  writeFileSync(join(src, 'out', 'report.md'), '# report\n');
  writeFileSync(join(src, 'docs.report.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'docs.report', kind: 'doc', title: 'Report',
    path: 'out/report.md', producedBy: { elan: 'e1', template: 't', role: 'maker' }, version: 1, facts: {} }));
  return { root, src, artifacts: join(root, 'artifacts') };
}

describe('hetero-body@1 contract', () => {
  test('the shipped contract parses and an incomplete one lists every missing key', () => {
    expect(c.schema).toBe('hetero-body@1');
    const broken = parseHeteroBodyContract(readFileSync(HETERO_BODY_CONTRACT_PATH, 'utf8').replace('hash: sha256', 'hash: md5').replace(/^doors:[\s\S]*?refuse_unknown_body/m, 'refuse_unknown_body'));
    expect('errors' in broken && broken.errors).toEqual(expect.arrayContaining(['handoff.hash: sha256', 'doors: body → door']));
  });

  test('an old contract that lists its slice bodies still launches them in that order, and an unknown shape is refused', () => {
    const shipped = readFileSync(HETERO_BODY_CONTRACT_PATH, 'utf8');
    const withSlice = (value: string) => parseHeteroBodyContract(shipped.replace(/^code_slice:\n(?:[ #].*\n)+/m, `code_slice: ${value}\n`));
    expect(withSlice('[subagent, child-harness]')).toMatchObject({ contract: { codeSlice: ['subagent', 'child-harness'], members: [{ body: 'subagent', state: 'on' }, { body: 'child-harness', state: 'on' }] } });
    for (const bad of ['[subagent, nobody]', '[]', '{}', 'subagent', '3']) {
      const got = withSlice(bad);
      expect('errors' in got && got.errors).toContain('code_slice: body → row, or a list of bodies that have a door');
    }
    const missing = parseHeteroBodyContract(shipped.replace(/^code_slice:\n(?:[ #].*\n)+/m, ''));
    expect('errors' in missing && missing.errors).toContain('code_slice: body → row, or a list of bodies that have a door');
  });
  test('a non-code goal walks its completion work graph · code stays on the code runtime · unknown deliverable refused', () => {
    expect(workGraphFor(c, { deliverable: 'document' })).toEqual({ kind: 'work-graph', completion: 'content', path: 'graphs/work/content.yaml', runtime: 'work-graph' });
    expect(workGraphFor(c, { completion: 'watch-brief', deliverable: 'document' })).toMatchObject({ kind: 'work-graph', path: 'graphs/work/watch-brief.yaml' });
    expect(workGraphFor(c, { deliverable: 'code' })).toEqual({ kind: 'code', completion: 'code-pr' });
    expect(workGraphFor(c, { deliverable: 'hologram' }).kind).toBe('refused');
    expect(workGraphFor(c, { completion: '../../untrusted' }).kind).toBe('refused');
  });

  test('maker → verifier handoff round-trips with sha256 · a changed file is refused · outside paths are refused', () => {
    const m = maker();
    const w = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: ['out/report.md'] });
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.manifest).toMatchObject({ from: { body: 'codex', door: 'mission' }, envelopes: ['docs.report'], partial: false });
    const v = verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256);
    expect(v.ok && v.outcome).toBe('ready');
    writeFileSync(join(m.artifacts, 'handoff', 'make', 'files', 'out', 'report.md'), 'tampered\n');
    const bad = verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256);
    expect(!bad.ok && bad.refusals[0]).toContain('changed after the maker handed it over');
    const outside = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make2', body: 'codex', sourceDir: m.src, files: ['../etc/passwd'] });
    expect(!outside.ok && outside.refusals[0]).toContain('outside the handoff root');
    expect(existsSync(join(m.artifacts, 'handoff', 'make2'))).toBe(false);
  });

  test('refuses Windows drive, stream and backslash handoff names on every host', () => {
    const m = maker();
    for (const name of ['C:report.md', 'report.md:stream', 'out\\report.md']) {
      if (process.platform !== 'win32') writeFileSync(join(m.src, name), 'unsafe');
      const result = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: [name], partial: true });
      expect(result.ok).toBe(false);
    }
  });

  test('refuses symlinked sources, destinations, and delivered files', () => {
    const m = maker();
    const input = { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: ['out/report.md'] };
    symlinkSync(join(m.src, 'out'), join(m.src, 'linked'), 'dir');
    expect(writeHandoffManifest(c, { ...input, files: ['linked/report.md'] }).ok).toBe(false);
    symlinkSync(join(m.src, 'docs.report.artifact.json'), join(m.src, 'linked.artifact.json'));
    expect(writeHandoffManifest(c, input).ok).toBe(false);
    renameSync(join(m.src, 'linked.artifact.json'), join(m.src, 'unlisted-link'));

    mkdirSync(m.artifacts);
    symlinkSync(m.src, join(m.artifacts, 'handoff'), 'dir');
    expect(writeHandoffManifest(c, input).ok).toBe(false);
    renameSync(join(m.artifacts, 'handoff'), join(m.artifacts, 'unlisted-link'));
    const w = writeHandoffManifest(c, input);
    if (!w.ok) throw new Error(w.refusals.join(', '));
    const p = handoffPaths(c, m.artifacts, input.node);
    renameSync(join(p.files, 'out'), join(p.files, 'original'));
    symlinkSync(join(m.src, 'out'), join(p.files, 'out'), 'dir');
    expect(verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256).ok).toBe(false);
    renameSync(join(p.files, 'out'), join(p.files, 'unlisted-link'));
    mkdirSync(join(p.files, 'out', 'report.md'), { recursive: true });
    expect(verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256).ok).toBe(false);
  });

  test('refuses a node ID or configured path that escapes the artifacts directory', () => {
    const m = maker();
    const input = { artifactsDir: m.artifacts, node: '../../escape', body: 'codex', sourceDir: m.src, files: ['out/report.md'] };
    expect(() => handoffPaths(c, m.artifacts, input.node)).toThrow();
    expect(writeHandoffManifest(c, input).ok).toBe(false);
    const unsafe = { ...c, handoff: { ...c.handoff, dir: '../{node}' } };
    expect(writeHandoffManifest(unsafe, { ...input, node: 'make' }).ok).toBe(false);
    expect(existsSync(m.artifacts)).toBe(false);
  });

  test('verifies all required metadata and the byte count', () => {
    const m = maker();
    const w = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: ['out/report.md'] });
    if (!w.ok) throw new Error(w.refusals.join(', '));
    const { partial, ...missingPartial } = w.manifest;
    expect(partial).toBe(false);
    for (const manifest of [
      missingPartial,
      { ...w.manifest, node: 'wrong' },
      { ...w.manifest, from: { body: 'codex', door: 'native' } },
      { ...w.manifest, reason: 1 },
      { ...w.manifest, envelopes: null },
      { ...w.manifest, files: w.manifest.files.map((file) => ({ ...file, bytes: file.bytes + 1 })) },
    ]) {
      const bytes = JSON.stringify(manifest);
      writeFileSync(w.manifestPath, bytes);
      expect(verifyHandoffManifest(c, m.artifacts, w.manifestPath, hash(bytes)).ok).toBe(false);
    }
  });

  test('automatically delivers and verifies the maker envelope alongside the report', () => {
    const m = maker();
    const w = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: ['out/report.md'] });
    if (!w.ok) throw new Error(w.refusals.join(', '));
    const name = 'docs.report.artifact.json';
    expect(w.manifest.files.map(({ path }) => path)).toContain(name);
    const v = verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256);
    if (!v.ok) throw new Error(v.refusals.join(', '));
    expect(v.readFile(name)?.toString('utf8')).toBe(readFileSync(join(m.src, name), 'utf8'));
    const altered = JSON.stringify({ ...w.manifest, files: w.manifest.files.filter(({ path }) => path !== name) });
    writeFileSync(w.manifestPath, altered);
    expect(verifyHandoffManifest(c, m.artifacts, w.manifestPath, hash(altered)).ok).toBe(false);
  });

  test('completed handoffs require an envelope and its target while partial handoffs can omit them', () => {
    const m = maker();
    const input = { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: [] };
    expect(writeHandoffManifest(c, input).ok).toBe(false);
    const w = writeHandoffManifest(c, { ...input, partial: true });
    if (!w.ok) throw new Error(w.refusals.join(', '));
    const v = verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256);
    expect(v.ok && v.outcome).toBe('partial');
    const altered = JSON.stringify({ ...w.manifest, partial: false });
    writeFileSync(w.manifestPath, altered);
    expect(verifyHandoffManifest(c, m.artifacts, w.manifestPath, hash(altered)).ok).toBe(false);
    renameSync(join(m.src, 'docs.report.artifact.json'), join(m.src, 'unlisted.json'));
    expect(writeHandoffManifest(c, { ...input, node: 'no-envelope', files: ['out/report.md'] }).ok).toBe(false);
  });

  test('an identical retry succeeds and a conflicting publish preserves the previous handoff', () => {
    const m = maker();
    const input = { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: ['out/report.md'] };
    const first = writeHandoffManifest(c, input);
    if (!first.ok) throw new Error(first.refusals.join(', '));
    expect(writeHandoffManifest(c, input)).toEqual(first);
    writeFileSync(join(m.src, 'out', 'report.md'), '# revised report\n');
    expect(writeHandoffManifest(c, input).ok).toBe(false);
    const previous = verifyHandoffManifest(c, m.artifacts, first.manifestPath, first.manifestSha256);
    if (!previous.ok) throw new Error(previous.refusals.join(', '));
    expect(previous.manifest).toEqual(first.manifest);
    expect(previous.readFile('out/report.md')?.toString('utf8')).toBe('# report\n');
  });

  test('the trusted run root rejects an otherwise valid foreign manifest', () => {
    const m = maker();
    const foreign = maker();
    const w = writeHandoffManifest(c, { artifactsDir: foreign.artifacts, node: 'make', body: 'codex', sourceDir: foreign.src, files: ['out/report.md'] });
    if (!w.ok) throw new Error(w.refusals.join(', '));
    expect(verifyHandoffManifest(c, foreign.artifacts, w.manifestPath, w.manifestSha256).ok).toBe(true);
    expect(verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256).ok).toBe(false);
  });

  test('directory handles survive path replacement without following an outside symlink', () => {
    const m = maker();
    const foreign = maker();
    writeFileSync(join(foreign.src, 'out', 'report.md'), 'outside');
    const source = HandoffDirectory.open(m.src);
    const out = source.directory('out');
    try {
      renameSync(join(m.src, 'out'), join(m.src, 'original'));
      symlinkSync(join(foreign.src, 'out'), join(m.src, 'out'), 'dir');
      expect(() => source.readFile('out/report.md')).toThrow();
      expect(out.readFile('report.md').toString()).toBe('# report\n');
      writeFileSync(join(foreign.src, 'out', 'foreign.md'), 'foreign');
      expect(out.entries()).toEqual(['report.md']);
      expect(() => source.directory('out/new', true)).toThrow();
      expect(existsSync(join(foreign.src, 'out', 'new'))).toBe(false);
    } finally {
      out.close();
      source.close();
    }
  });

  test('a verified reader returns the checked bytes even if the published file changes', () => {
    const m = maker();
    const w = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: ['out/report.md'] });
    if (!w.ok) throw new Error(w.refusals.join(', '));
    const v = verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256);
    if (!v.ok) throw new Error(v.refusals.join(', '));
    writeFileSync(join(handoffPaths(c, m.artifacts, 'make').files, 'out', 'report.md'), 'changed');
    v.readFile('out/report.md')?.fill(0);
    expect(v.readFile('out/report.md')?.toString()).toBe('# report\n');
  });

  test('rejects a substituted manifest even when it accurately describes substituted files', () => {
    const m = maker();
    const w = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: ['out/report.md'] });
    if (!w.ok) throw new Error(w.refusals.join(', '));
    const replacement = 'substituted';
    writeFileSync(join(handoffPaths(c, m.artifacts, 'make').files, 'out', 'report.md'), replacement);
    const files = w.manifest.files.map((file) => file.path === 'out/report.md'
      ? { ...file, bytes: Buffer.byteLength(replacement), sha256: hash(replacement) } : file);
    const altered = JSON.stringify({ ...w.manifest, files });
    writeFileSync(w.manifestPath, altered);
    expect(verifyHandoffManifest(c, m.artifacts, w.manifestPath, hash(altered)).ok).toBe(true);
    expect(verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256).ok).toBe(false);
  });

  test('staging writes and cleanup stay with the original parent after its path is replaced', () => {
    const m = maker();
    const foreign = maker();
    const parent = HandoffDirectory.open(m.src);
    const moved = join(m.root, 'original-maker');
    try {
      renameSync(m.src, moved);
      symlinkSync(foreign.src, m.src, 'dir');
      const name = parent.stage();
      mkdirSync(join(foreign.src, name));
      writeFileSync(join(foreign.src, name, 'keep'), 'untouched');
      const stage = parent.directory(name);
      try {
        stage.writeFile('nested/report.md', Buffer.from('staged'));
        expect(readFileSync(join(moved, name, 'nested', 'report.md'), 'utf8')).toBe('staged');
        expect(existsSync(join(foreign.src, name, 'nested'))).toBe(false);
      } finally {
        stage.close();
        parent.discard(name);
      }
      expect(existsSync(join(moved, name))).toBe(false);
      expect(readFileSync(join(foreign.src, name, 'keep'), 'utf8')).toBe('untouched');
    } finally {
      parent.close();
    }
  });

  test('timeout salvage writes a partial handoff · a supervisor stop does not · unknown body has no door', () => {
    expect(salvageWritesHandoff(c, 'goal timeout: 90 min')).toBe(true);
    expect(salvageWritesHandoff(c, 'budget spent')).toBe(true);
    expect(salvageWritesHandoff(c, 'supervisor stop: operator')).toBe(false);
    expect(salvageWritesHandoff(c, null)).toBe(false);
    const m = maker();
    const w = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'child-harness', sourceDir: m.src, files: ['out/report.md'], partial: true, reason: 'goal timeout: 90 min' });
    const v = w.ok ? verifyHandoffManifest(c, m.artifacts, w.manifestPath, w.manifestSha256) : null;
    expect(v?.ok && v.outcome).toBe('partial');
    expect(doorFor(c, 'claude-acp')).toEqual({ door: 'acp' });
    expect('refused' in doorFor(c, 'gpt-local')).toBe(true);
  });
});
