import { captureUnion } from './GREEN-UNION-REVIEW-COMPARES-TO-FIXED-BASE-C1-1.js';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-UNION-REVIEW-COMPARES-TO-FIXED-BASE-C1-3', title: 'C1-3: command-review', async run({ universeRoot }) {
  try {
    const fixture = await captureUnion(join(universeRoot, 'union'));
    if (!fixture.result.ok) return simWorldFailure('fixture: union failed', String(fixture.result.failure));
    if (fixture.posts.length !== 4 || fixture.posts.filter(p => p.id.startsWith('read')).length !== 2 || fixture.posts.filter(p => p.id.startsWith('check')).length !== 2) return simWorldFailure('fixture: missing review or verify', JSON.stringify(fixture.posts));
    const gitAt = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args], {encoding:'utf8'}).trim();
    for (const p of fixture.posts) {
      const mergeBase = gitAt(p.repo, 'merge-base', fixture.remoteBase, p.head);
      const expected = gitAt(p.repo, 'diff', '--name-only', mergeBase, p.head).split('\n').filter(Boolean).sort();
      if (p.localMain !== fixture.staleBase || fixture.remoteBase === fixture.staleBase || expected.length < 2 || expected.includes('upstream-only.txt')) return simWorldFailure('fixture: stale main or multiple changes absent', JSON.stringify({p, expected, mergeBase}));
      const mode: string = 'command-review';
      if (mode === 'endpoints') {
        if (!p.goal.includes(`merge-base ${mergeBase}`) || !p.goal.includes(`combined head ${p.head}`) || !p.goal.includes(`git diff ${mergeBase}..${p.head}`)) return simWorldFailure('C1-3: endpoints', p.goal);
      } else if (mode === 'files') {
        const match = p.goal.match(/Changed files \((\d+)\): ([^\n]*?)\.(?:\s|$)/u);
        const actual = match && match[2] !== 'none' ? match[2]!.split(', ').sort() : [];
        if (!match || Number(match[1]) !== expected.length || JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('C1-3: files', JSON.stringify({goal:p.goal, expected, actual}));
      } else if (mode === 'command-both' || p.id.startsWith('read')) {
        const match = p.goal.match(/run `git diff ([^`]+)`/u);
        if (!match || !/^[A-Za-z0-9.~^/-]+\.\.[A-Za-z0-9.~^/-]+$/u.test(match[1]!)) return simWorldFailure('C1-3: command missing', p.goal);
        const command = match[1]!; gitAt(p.repo, 'diff', command);
        const actual = gitAt(p.repo, 'diff', '--name-only', command).split('\n').filter(Boolean).sort();
        if (command !== `${mergeBase}..${p.head}` || JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('C1-3: command', JSON.stringify({command, expected, actual}));
        if (mode === 'command-review') {
          const files = p.goal.match(/Changed files \((\d+)\): ([^\n]*?)\.(?:\s|$)/u);
          const listed = files && files[2] !== 'none' ? files[2]!.split(', ').sort() : [];
          if (!files || Number(files[1]) !== expected.length || JSON.stringify(listed) !== JSON.stringify(expected)) return simWorldFailure('C1-3: reviewer file list', JSON.stringify({listed, expected}));
        }
      }
    }
    return {ok:true as const};
  } catch (error) { return simWorldFailure('C1-3: execution', String(error instanceof Error ? error.stack : error)); }
} }];
