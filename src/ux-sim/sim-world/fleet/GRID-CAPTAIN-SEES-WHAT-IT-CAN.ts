import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, seePiece } from '../../../kit/grid/captain-live.js';
import { envelopeId, toBody } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';
import { plainWork } from './grid-work-envelope.js';

const time = 1800000000000;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function run(root: string) {
  const repo = join(root, 'repo'), dir = join(root, 'chunk'); mkdirSync(repo, { recursive: true }); mkdirSync(dir);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'rule.ts'), 'export const value = () => 0;\n');
  writeFileSync(join(repo, 'rule.test.ts'), "import { test, expect } from 'bun:test'; import { value } from './rule.js'; test('value', () => expect(value()).toBe(1));\n");
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base'); const base = git(repo, 'rev-parse', 'HEAD');
  const rows = [
    // It stands first: a commit this server lacks stops only its own piece, and every code piece below goes on to its end.
    { name: 'words about a missing commit', state: 'proven', show: [], expect: 'stuck', calls: 0, data: true, about: 'f'.repeat(40) },
    { name: 'measured green', state: 'not-measured', show: ['rule.test.ts'], expect: 'taken', calls: 1 },
    { name: 'measured red', state: 'not-measured', show: ['rule.test.ts'], expect: 'stuck', calls: 2, red: true },
    { name: 'unseen proven', state: 'proven', show: [], expect: 'said', calls: 1 },
    { name: 'unseen not measured', state: 'not-measured', show: [], expect: 'said', calls: 1 },
    { name: 'unseen not done', state: 'not-done', show: [], expect: 'stuck', calls: 2 },
    { name: 'not done green', state: 'not-done', show: ['rule.test.ts'], expect: 'said', calls: 1 },
    { name: 'not done red', state: 'not-done', show: ['rule.test.ts'], expect: 'stuck', calls: 2, red: true },
    { name: 'no commit', state: 'not-measured', show: ['rule.test.ts'], expect: 'stuck', calls: 2, noCommit: true },
    { name: 'data answer', state: 'proven', show: [], expect: 'answered', calls: 1, data: true },
    { name: 'kept green', state: 'not-measured', show: ['kept', 'neighbours'], expect: 'taken', calls: 1 },
    { name: 'green and unseen', state: 'not-measured', show: ['rule.test.ts'], expect: 'said', calls: 1, mixed: true },
  ] as const;
  const work = rows.map(r => plainWork({ do: r.name, inputs: [], write: [], ...('data' in r ? { gives: 'data' as const } : {}), ...('about' in r ? { about: r.about } : {}), done: [{ id: 'D1', text: 'data' in r ? `Commit ${base} is in the history` : 'the rule holds', show: r.show }, ...('mixed' in r ? [{ id: 'D2', text: 'another condition' }] : [])] }));
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 2, envelopes: work }));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: time + 3600000 }));
  const calls: Record<string, number> = {};
  await captainHere(dir, repo, { now: () => time, see: (c, e, h, j, cuts) => seePiece(dir, repo, c, e, h, j, cuts), batch: async goal => {
    const i = work.findIndex(e => goal.goal.includes(envelopeId(e))), row = rows[i]!, e = work[i]!;
    const n = calls[row.name] = (calls[row.name] ?? 0) + 1;
    if (n > 1 && 'red' in row) assert.match(goal.goal, /D1 red/u, 'the next body receives the red result');
    const reply = `GRID_RECEIPT ${envelopeId(e)}\nD1 ${row.state} ${'data' in row ? base : `the body explains ${row.name}`}\n${'mixed' in row ? 'D2 not-measured another reason\n' : ''}${'data' in row ? 'answer the fact\n' : ''}GRID_END`;
    if ('noCommit' in row || 'data' in row) return [{ id: goal.id, state: 'done', summary: '', reply }];
    const at = join(root, `w-${i}-${n}`), branch = `w-${i}-${n}`;
    git(repo, 'worktree', 'add', '-q', '-b', branch, at, goal.base);
    writeFileSync(join(at, 'rule.ts'), `export const value = () => ${'red' in row ? 2 : 1};\n`);
    git(at, 'add', '.'); git(at, 'commit', '-q', '--allow-empty', '-m', reply);
    return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(at, 'rev-parse', 'HEAD')}` }];
  } });
  const ledger = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  rows.forEach((r, i) => {
    const got = ledger.filter(x => x.envelope === envelopeId(work[i]!));
    assert.equal(got.at(-1)?.settled, r.expect, `${r.name}: ${JSON.stringify(got)}`);
    assert.equal(calls[r.name] ?? 0, r.calls, r.name);
    if (r.state !== 'proven' && r.expect === 'said') assert.match(got.at(-1).why, 'mixed' in r ? /another reason/u : /the body explains/u, r.name);
    if ('mixed' in r) assert.deepEqual(got.at(-1).seen.map((s: { state: string }) => s.state), ['green', 'said']);
    if ('red' in r) assert.match(got.at(-1).why, /D1 red/u, r.name);
    if ('about' in r) { assert.match(got.at(-1).why, /f{40} is not on this server/u); return; }
    if ('data' in r) assert.equal(got.at(-1).words, 'the fact');
  });
  const text = toBody(work[rows.findIndex(r => r.name === 'kept green')]!, 'subagent').text;
  assert.match(text, /each line main changed/i); assert.match(text, /commit message/i); assert.match(text, /conflict mark/i);
  return rows.map(r => r.name);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-CAPTAIN-SEES-WHAT-IT-CAN', title: 'The captain measures what it can, even when the body could not', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await run(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the captain did not settle as promised', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
