import { expect, setDefaultTimeout, test } from 'bun:test';
import { GitWorld } from './fixture.js';
import { smartRefreshSync } from './smart-refresh.js';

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
