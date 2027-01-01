import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitAt } from '../../git-fs/smart-run.js';
import { findingGone, type GoneReviewer } from './finding-gone.js';

test('missing maker conversation selects another company before reading the proof', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'finding-selection-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    mkdirSync(join(repo, 'src/ux-sim/worlds/packs/supervisors'), { recursive: true });
    mkdirSync(join(repo, 'src/ux-sim/sim-world'), { recursive: true });
    writeFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/test.yaml'), 'scenarios:\n  - id: test\n    module: src/ux-sim/sim-world/test.ts\n');
    writeFileSync(join(repo, 'src/ux-sim/sim-world/test.ts'), "save('');\n");
    writeFileSync(join(repo, 'src/names.ts'), "if (!name) throw new Error('empty');\n");
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture');
    const commit = git('rev-parse', 'HEAD');
    const decisions: boolean[] = [], readers: string[] = [];
    const reviewer: GoneReviewer = async (_makers, allowSame) => {
      decisions.push(allowSame === true);
      const brain = allowSame ? 'acp:codex/gpt-reviewer' : 'acp:claude/opus';
      return { brain, ask: async question => {
        readers.push(brain);
        const id = /=== FINDING ([0-9a-f]{12}) /u.exec(question)![1]!;
        return { brain, conversation: 'reader-session', text: JSON.stringify({ schema: 'finding-gone@1', answers: [{ id, answer: 'gone', now: { file: 'src/names.ts', line: 1, text: "if (!name) throw new Error('empty');" }, fix: { file: 'src/names.ts', line: 1, text: "if (!name) throw new Error('empty');" }, scene_shows: 'yes', scene_line: { file: 'src/ux-sim/sim-world/test.ts', line: 1, text: "save('');" }, red_says: 'expected refused observed saved', missing: '', why: 'the guard stands' }] }) };
      } };
    };
    const input = { git: gitAt(repo), main: commit, finding: 'Empty name passes in src/names.ts', raised: { pr: 1, landed: commit }, repair: { pr: 2, landed: commit }, fixLines: [{ file: 'src/names.ts', line: 1, text: "if (!name) throw new Error('empty');" }], scene: 'supervisors/test', makers: ['gpt-maker'], red: 'expected refused observed saved', allowSame: true };
    for (const makerConversations of [undefined, [], ['  ']]) {
      const result = await findingGone({ ...input, makerConversations }, reviewer);
      expect('check' in result && result.check.brain).toBe('acp:claude/opus');
    }
    const known = await findingGone({ ...input, makerConversations: ['maker-session'] }, reviewer);
    expect('check' in known && known.check.brain).toBe('acp:codex/gpt-reviewer');
    expect(decisions).toEqual([false, false, false, true]);
    expect(readers).toEqual(['acp:claude/opus', 'acp:claude/opus', 'acp:claude/opus', 'acp:codex/gpt-reviewer']);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
