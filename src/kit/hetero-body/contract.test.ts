import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  doorFor, loadHeteroBodyContract, parseHeteroBodyContract, salvageWritesHandoff, verifyHandoffManifest, workGraphFor, writeHandoffManifest,
  HETERO_BODY_CONTRACT_PATH,
} from './contract.js';

const c = loadHeteroBodyContract();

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

  test('a non-code goal walks its completion work graph · code stays on the code runtime · unknown deliverable refused', () => {
    expect(workGraphFor(c, { deliverable: 'document' })).toEqual({ kind: 'work-graph', completion: 'content', path: 'graphs/work/content.yaml', runtime: 'work-graph' });
    expect(workGraphFor(c, { completion: 'watch-brief', deliverable: 'document' })).toMatchObject({ kind: 'work-graph', path: 'graphs/work/watch-brief.yaml' });
    expect(workGraphFor(c, { deliverable: 'code' })).toEqual({ kind: 'code', completion: 'code-pr' });
    expect(workGraphFor(c, { deliverable: 'hologram' }).kind).toBe('refused');
  });

  test('maker → verifier handoff round-trips with sha256 · a changed file is refused · outside paths are refused', () => {
    const m = maker();
    const w = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'codex', sourceDir: m.src, files: ['out/report.md'] });
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.manifest).toMatchObject({ from: { body: 'codex', door: 'mission' }, envelopes: ['docs.report'], partial: false });
    const v = verifyHandoffManifest(c, w.manifestPath);
    expect(v.ok && v.outcome).toBe('ready');
    writeFileSync(join(m.artifacts, 'handoff', 'make', 'files', 'out', 'report.md'), 'tampered\n');
    const bad = verifyHandoffManifest(c, w.manifestPath);
    expect(!bad.ok && bad.refusals[0]).toContain('changed after the maker handed it over');
    const outside = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make2', body: 'codex', sourceDir: m.src, files: ['../etc/passwd'] });
    expect(!outside.ok && outside.refusals[0]).toContain('outside the handoff root');
    expect(existsSync(join(m.artifacts, 'handoff', 'make2'))).toBe(false);
  });

  test('timeout salvage writes a partial handoff · a supervisor stop does not · unknown body has no door', () => {
    expect(salvageWritesHandoff(c, 'goal timeout: 90 min')).toBe(true);
    expect(salvageWritesHandoff(c, 'budget spent')).toBe(true);
    expect(salvageWritesHandoff(c, 'supervisor stop: operator')).toBe(false);
    expect(salvageWritesHandoff(c, null)).toBe(false);
    const m = maker();
    const w = writeHandoffManifest(c, { artifactsDir: m.artifacts, node: 'make', body: 'child-harness', sourceDir: m.src, files: ['out/report.md'], partial: true, reason: 'goal timeout: 90 min' });
    const v = w.ok ? verifyHandoffManifest(c, w.manifestPath) : null;
    expect(v?.ok && v.outcome).toBe('partial');
    expect(doorFor(c, 'claude-acp')).toEqual({ door: 'acp' });
    expect('refused' in doorFor(c, 'gpt-local')).toBe(true);
  });
});
