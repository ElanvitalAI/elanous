// HQ-ASKS-GIT-ONCE — two questions that HQ put to Git again and again are put once.
//
// S: every goal looks for its words in the repository, and every round of the fleet measures the repairs that wait. C (12-26, 8 minutes of HQ): each word was
// searched twice, 178 s of CPU for one goal; two heads that Git could not measure took 139 s, asked again in every round. A: one search a word, and a rest
// for a head that failed after a long look. Real Git and the shipped doors; a `git` in front of it counts what was asked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { searchCodebase } from '../../../autopilot/mission-codebase-gate.js';
import { repairStandingReader } from '../../../kit/fleet-conductor/light-repair.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-ASKS-GIT-ONCE', title: 'A word is searched once, and a head that Git cannot measure is not asked again in every round',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'git-once-')), repo = join(root, 'repo'), log = join(root, 'asked'), path = process.env.PATH;
    const real = String(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout).trim();
    for (const [file, text] of [['src/lighthouse.ts', 'lighthouse keeper\n'], ['scripts/keeper.ts', 'keeper\n'], ['docs/lighthouse.md', 'lighthouse keeper\n']] as const) {
      mkdirSync(join(repo, file, '..'), { recursive: true }); writeFileSync(join(repo, file), text);
    }
    spawnSync(real, ['init', '-q', repo]); spawnSync(real, ['-C', repo, 'add', '.']);
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin', 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`); chmodSync(join(root, 'bin', 'git'), 0o755);
    process.env.PATH = `${join(root, 'bin')}:${path}`;
    try {
      const found = await searchCodebase(['lighthouse', 'keeper'], 12, repo);
      const greps = readFileSync(log, 'utf8').split('\n').filter(line => line.includes('grep'));
      recorder.event('git.words', { found, greps: greps.length });
      assert.deepEqual([...found].sort(), ['scripts/keeper.ts', 'src/lighthouse.ts'], 'the code is found, the document is not taken for code');
      assert.equal(greps.length, 2, greps.join(' | '));
    } finally { process.env.PATH = path; }

    const policy = loadFleetConductorPolicy(), dir = join(root, 'fleet'); mkdirSync(dir);
    const asked: string[] = [], stuck = 'a'.repeat(40), notHere = 'b'.repeat(40), good = 'c'.repeat(40);
    // each round is a process of its own: a new reader over the same folder
    const round = async () => {
      const standing = repairStandingReader(root, dir, policy, repo, async head => {
        asked.push(head);
        if (head === stuck) await new Promise(done => setTimeout(done, 1100)); // wait-reason: a look that is long for a size
        return head === good ? '2\t1\tsrc/a.ts' : null;
      });
      await standing.ahead([stuck, notHere, good]);
      return standing(1, good).lines;
    };
    assert.deepEqual([await round(), await round(), await round()], [3, 3, 3]);
    const times = (head: string) => asked.filter(x => x === head).length;
    recorder.event('git.sizes', { stuck: times(stuck), notHere: times(notHere), good: times(good) });
    assert.deepEqual([times(stuck), times(notHere), times(good)], [1, 3, 1], 'the long look rests, the missing head is asked again, the measured one never');
    assert.ok(existsSync(join(dir, 'repair-sizes-unread.json')));
    return { ok: true };
  },
}];
