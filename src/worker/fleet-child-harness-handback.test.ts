// ELAN-ARTIFACT-HANDBACK — what a child-harness body wrote under artifacts/ (its capsule worktree or the harness's nested branch
// checkout) reaches the body's artifacts dir, so the organ reads the envelopes even when the PR step failed (12-04 demo run7 aws2).
import { execFileSync } from 'node:child_process';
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

test('CAPSULE-HANDBACK-OWN-FILES: artifacts the repository tracks are handed back only when the body changed them', () => {
  const repo = mkdtempSync(join(tmpdir(), 'handback-'));
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
  const envelope = (id: string) => JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id, path: `artifacts/${id}.md`,
    producedBy: { elan: 'demo', template: 'demo', role: 'maker' }, version: 1, facts: {} });
  const write = (name: string, body: string) => writeFileSync(join(repo, 'artifacts', name), body);
  try {
    git(repo, ['init', '-q']); mkdirSync(join(repo, 'artifacts', 'old folder'), { recursive: true });
    write('demo.artifact.json', envelope('demo')); write('demo.md', 'demo'); write('old folder/note.md', 'old');
    git(repo, ['add', '-A']); git(repo, ['commit', '-qm', 'base']);
    const base = git(repo, ['rev-parse', 'HEAD']).trim();
    const out = (name: string) => join(repo, 'out', name);
    expect(handbackArtifacts([repo], out('idle'), base, git)).toEqual([]);
    expect(readArtifactEnvelopes(out('idle')).envelopes).toEqual([]);
    // One new file, one committed edit of a tracked file, one untouched folder.
    write('mine.artifact.json', envelope('mine')); write('demo.md', 'edited'); git(repo, ['commit', '-qam', 'edit']);
    expect(handbackArtifacts([repo], out('made'), base, git)).toEqual([join(repo, 'artifacts')]);
    expect(readdirSync(out('made')).sort()).toEqual(['demo.md', 'mine.artifact.json']);
    // An unreadable base never loses what the body made.
    expect(handbackArtifacts([repo], out('fallback'), 'no-such-commit', git)).toEqual([join(repo, 'artifacts')]);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
