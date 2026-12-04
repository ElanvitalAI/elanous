// ELAN-ARTIFACT-HANDBACK — what a child-harness body wrote under artifacts/ (its capsule worktree or the harness's nested branch
// checkout) reaches the body's artifacts dir, so the organ reads the envelopes even when the PR step failed (12-04 KD run7 aws2).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readArtifactEnvelopes } from '../kit/elan-organ/artifact.js';
import { handbackArtifacts, nestedWorktrees } from './fleet-child-harness.js';

test('ELAN-ARTIFACT-HANDBACK: envelopes in the nested harness checkout are handed back to the body artifacts dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handback-'));
  try {
    const worktree = join(dir, 'capsule', 'body-1');
    const nested = join(`${worktree}.worktrees`, 'self-impl-x');
    mkdirSync(join(nested, 'artifacts'), { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(nested, 'artifacts', 'mice.requirements.md'), '# req\n');
    writeFileSync(join(nested, 'artifacts', 'mice.requirements.artifact.json'), JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id: 'mice.requirements', kind: 'doc', title: 'req', path: 'artifacts/mice.requirements.md',
      producedBy: { elan: 'self-implement', template: 'mice-analyst', role: 'analyst' }, version: 1, facts: { booth_area_m2: 54 } }));
    const into = join(dir, 'run', 'bodies', 'body-1', 'artifacts');
    expect(nestedWorktrees(worktree)).toEqual([nested]);
    expect(handbackArtifacts([worktree, ...nestedWorktrees(worktree)], into)).toEqual([join(nested, 'artifacts')]);
    expect(readdirSync(into).sort()).toEqual(['mice.requirements.artifact.json', 'mice.requirements.md']);
    expect(readFileSync(join(into, 'mice.requirements.md'), 'utf8')).toBe('# req\n');
    const r = readArtifactEnvelopes(into);
    expect([r.envelopes.map(e => e.id), r.refused.length]).toEqual([['mice.requirements'], 0]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ELAN-ARTIFACT-HANDBACK: a body that wrote nothing hands back nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handback-'));
  try {
    const worktree = join(dir, 'body-2');
    mkdirSync(worktree, { recursive: true });
    expect(nestedWorktrees(worktree)).toEqual([]);
    expect(handbackArtifacts([worktree], join(dir, 'out'))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
