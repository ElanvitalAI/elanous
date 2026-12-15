import { expect, setDefaultTimeout, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitWorld } from './fixture.js';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { smartRefreshSync, type SmartRefreshInput } from './smart-refresh.js';

setDefaultTimeout(180_000);

for (const method of ['merge', 'rebuild'] as const) {
  for (let seed = 1; seed <= 5; seed++) {
    for (const scenario of ['array', 'key-conflict', 'invalid-json', 'invalid-yaml'] as const) {
      test(`${method} seed ${seed}: ${scenario}`, () => {
        const path = scenario === 'invalid-yaml' ? 'data.yaml' : 'data.json';
        const base = scenario === 'invalid-yaml' ? 'a: 0\nb: 0\n' : scenario === 'array' ? `{"rows":[${seed}]}\n` : `{"key":0,"seed":${seed}}\n`;
        const ours = scenario === 'invalid-yaml' ? 'a: [\nb: 0\n' : scenario === 'array' ? `{"rows":[${seed},${seed + 10}]}\n` : scenario === 'invalid-json' ? `{"key":1,"seed":${seed},}\n` : `{"key":1,"seed":${seed}}\n`;
        const theirs = scenario === 'invalid-yaml' ? 'a: 0\nb: 1\n' : scenario === 'array' ? `{"rows":[${seed},${seed + 20}]}\n` : `{"key":2,"seed":${seed}}\n`;
        const w = new GitWorld({ [path]: base, 'parent.txt': 'base\n' });
        try {
          let parent: string | undefined;
          if (method === 'rebuild') parent = w.onBranch('parent', { 'parent.txt': 'landed\n' }, 'parent', 'main');
          const head = w.onBranch('pr', { [path]: ours }, 'child', parent ? 'parent' : 'main');
          if (parent) w.squashLand('parent');
          w.onMain({ [path]: theirs });
          const result = smartRefreshSync({ repo: w.land, pr: seed, head, branch: 'pr', parentHeads: parent ? [parent] : [], lockDir: w.lockDir });
          if (scenario === 'array') {
            expect(result.result).toBe(method === 'merge' ? 'merged' : 'rebuilt');
            expect(new Set(JSON.parse(w.show('pr', path)).rows)).toEqual(new Set([seed, seed + 10, seed + 20]));
          } else {
            expect(result.result).toBe('conflict');
            if (result.result === 'conflict') expect(result.card).toContain('needs-finisher');
            expect(w.remoteHead('pr')).toBe(head);
          }
        } finally { w.dispose(); }
      });
    }
  }
}

// REPAIR-STRUCTURED-SCOPE (12-09): a branch far behind main — main changed many json/yaml files. The structured check reads only
// the paths whose merged content differs from main (what this merge produced), never main's own files one spawn each.
for (const conflicted of [false, true]) {
  test(`merge far behind main (${conflicted ? 'worktree ladder' : 'merge-tree fast path'}): structured check reads only paths that differ from main`, () => {
    const mainFiles: Record<string, string> = {};
    for (let i = 0; i < 40; i++) mainFiles[`cfg/m${i}.json`] = `{"v":${i}}\n`;
    // both.json: both sides change it (different lines) → the merge writes a blob neither parent has → it must be read
    const both = (a: number, b: number) => `{\n  "a": ${a},\n  "x1": 1,\n  "x2": 2,\n  "x3": 3,\n  "b": ${b}\n}\n`;
    const w = new GitWorld({ 'both.json': both(0, 0), 'note.txt': 'base\n' });
    try {
      const head = w.onBranch('pr', { 'both.json': both(1, 0), ...(conflicted ? { 'note.txt': 'pr\n' } : {}) }, 'child', 'main');
      w.onMain({ ...mainFiles, 'both.json': both(0, 1), ...(conflicted ? { 'note.txt': 'main\n' } : {}) });
      const shown: string[] = [];
      const gitFor = (cwd: string): GitRun => { const g = gitAt(cwd); return (args, opts) => { if (args[0] === 'show') shown.push(String(args[1])); return g(args, opts); }; };
      const extraResolve: SmartRefreshInput['extraResolve'] = (git, wt, remaining) => {
        expect(remaining.map(f => f.path)).toEqual(['note.txt']);
        writeFileSync(join(wt, 'note.txt'), 'pr and main\n');
        git(['add', '--', 'note.txt']);
        return { resolved: remaining.map(f => ({ path: f.path, rule: 'rerere' as const })), remaining: [] };
      };
      const result = smartRefreshSync({ repo: w.land, pr: 1, head, branch: 'pr', lockDir: w.lockDir, gitFor, ...(conflicted ? { extraResolve } : {}) });
      expect(result.result).toBe('merged');
      const structuredReads = shown.filter(s => /\.json$/.test(s));
      expect(structuredReads.some(s => s.endsWith('both.json'))).toBe(true);
      expect(structuredReads.filter(s => s.includes('cfg/m'))).toEqual([]);
    } finally { w.dispose(); }
  });
}

test('merge far behind main: the scope diff failing reads every candidate and still rejects an invalid one (fail-safe)', () => {
  const w = new GitWorld({ 'own.txt': 'base\n', 'cfg/ok.json': '{"v":0}\n', 'cfg/bad.json': '{"v":0}\n' });
  try {
    const head = w.onBranch('pr', { 'own.txt': 'pr\n' }, 'child', 'main');
    w.onMain({ 'cfg/ok.json': '{"v":1}\n', 'cfg/bad.json': '{"v":1,}\n' });
    const shown: string[] = [];
    const gitFor = (cwd: string): GitRun => { const g = gitAt(cwd); return (args, opts) => {
      const scope = args.length === 5 && args[0] === 'diff' && ((args[1] === '--name-only' && args[2] === '-z') || (args[1] === '--cached' && args[3] === '-z'));
      if (scope) return { status: 1, stdout: '', stderr: 'scope diff refused (test)' };
      if (args[0] === 'show') shown.push(String(args[1]));
      return g(args, opts);
    }; };
    const result = smartRefreshSync({ repo: w.land, pr: 3, head, branch: 'pr', lockDir: w.lockDir, gitFor });
    expect(shown.filter(s => s.includes('cfg/')).length).toBe(2);
    expect(result.result).toBe('conflict');
    if (result.result === 'conflict') expect(result.remaining.map(f => f.path)).toEqual(['cfg/bad.json']);
    expect(w.remoteHead('pr')).toBe(head);
  } finally { w.dispose(); }
});
