// CAPTAIN-ALONE — exercise the real captain and durable receipts on a simulated server.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, type CaptainPorts } from '../../../kit/grid/captain-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function runJob(root: string, cut: boolean) {
  const repo = join(root, 'repo'), dir = join(root, 'chunk');
  mkdirSync(join(repo, 'src'), { recursive: true }); mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'src/a.txt'), 'old a\n'); writeFileSync(join(repo, 'src/b.txt'), 'old b\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base'); const base = git(repo, 'rev-parse', 'HEAD');
  const work = ['a', 'b'].map(x => plainWork({ do: `Repair src/${x}.txt.`, write: [`src/${x}.txt`], done: [{ id: 'D1', text: `${x} is repaired` }] }));
  const chunk = (captain: string) => writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'alone', captain, base, places: 1, tries: 2, envelopes: work }));
  const lease = (captain: string, until: number) => writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'alone', captain, until }));
  const calls: string[] = [];
  const batch: CaptainPorts['batch'] = async goal => {
    const index = work.findIndex(e => goal.goal.includes(envelopeId(e))); assert.ok(index >= 0);
    const name = ['a', 'b'][index]!; calls.push(name);
    if (cut && calls.length === 2) { lease('first', 0); return [{ id: goal.id, state: 'failed', summary: 'captain disappeared' }]; }
    const folder = join(root, `body-${calls.length}`), branch = `body-${calls.length}`;
    git(repo, 'worktree', 'add', '-q', '-b', branch, folder, goal.base);
    writeFileSync(join(folder, `src/${name}.txt`), `repaired ${name}\n`);
    git(folder, 'add', '.');
    const receipt = `GRID_RECEIPT ${envelopeId(work[index]!)}\nD1 proven repaired\nGRID_END`;
    git(folder, 'commit', '-qm', `repair ${name}\n\n${receipt}`);
    return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(folder, 'rev-parse', 'HEAD')}\n${receipt}` }];
  };
  const ports: CaptainPorts = { batch, now: () => 1, see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'simulated external check' }])) };
  chunk('first'); lease('first', 100);
  let end = await captainHere(dir, repo, ports);
  if (cut) {
    assert.equal(end.stopped, 'lease-lost');
    assert.deepEqual(calls, ['a', 'b']);
    chunk('replacement'); lease('replacement', 100);
    end = await captainHere(dir, repo, ports);
    assert.deepEqual(calls, ['a', 'b', 'b'], 'replacement must not rerun the finished part');
  } else assert.deepEqual(calls, ['a', 'b']);
  assert.deepEqual([end.done, end.stuck, end.stopped, end.left.length], [2, 0, null, 0]);
  assert.ok(end.head);
  const files = ['a', 'b'].map(name => git(repo, 'show', `${end.head}:src/${name}.txt`));
  assert.deepEqual(files, ['repaired a', 'repaired b']);
  const disk = JSON.parse(readFileSync(join(dir, 'end.json'), 'utf8')) as { done: number; head: string };
  assert.equal(disk.done, 2); assert.equal(disk.head, end.head);
  return files;
}

// The outside maker and reader are separate fake conversations; captain, git and its result are real.
async function checkedJob(root: string, readerMode: 'independent' | 'same-session' | 'missing-line') {
  const repo = join(root, 'repo'), dir = join(root, 'chunk');
  mkdirSync(join(repo, 'src'), { recursive: true }); mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'src/a.txt'), 'old a\n'); writeFileSync(join(repo, 'src/b.txt'), 'old b\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  const work = ['a', 'b'].map(name => plainWork({ do: `Repair src/${name}.txt.`, inputs: [], write: [`src/${name}.txt`], done: [{ id: 'D1', text: `${name} has the new value` }, { id: 'D2', text: `${name} has a newline` }] }));
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'checked', captain: 'captain', base, places: 1, tries: 1, envelopes: work }));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'checked', captain: 'captain', until: 100 }));
  const made: string[] = [], checked: string[] = [];
  const end = await captainHere(dir, repo, {
    now: () => 1,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'needs independent reading' }])),
    batch: async goal => {
      const index = work.findIndex(e => goal.goal.includes(envelopeId(e))); assert.ok(index >= 0);
      const name = ['a', 'b'][index]!, branch = `maker-${name}`, folder = join(root, branch); made.push(name);
      git(repo, 'worktree', 'add', '-q', '-b', branch, folder, goal.base);
      writeFileSync(join(folder, `src/${name}.txt`), `new ${name}\n`); git(folder, 'add', '.');
      const receipt = `GRID_RECEIPT ${envelopeId(work[index]!)}\nD1 proven value\nD2 proven newline\nGRID_END`;
      git(folder, 'commit', '-qm', `repair ${name}\n\n${receipt}`);
      return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(folder, 'rev-parse', 'HEAD')}\n${receipt}`, sessionId: 'maker-session', answeredBy: [{ provider: 'sim', model: 'maker' }] }];
    },
    read: { companyOf: b => b.model, batch: async goal => {
      const index = work.findIndex(e => goal.goal.includes(envelopeId(e))); assert.ok(index >= 0);
      const name = ['a', 'b'][index]!; checked.push(name);
      assert.ok(goal.goal.includes(`- D1: ${name} has the new value`));
      assert.ok(goal.goal.includes(`- D2: ${name} has a newline`));
      assert.ok(goal.goal.includes(`+new ${name}`));
      const reply = `GRID_READ ${envelopeId(work[index]!)}\nD1 yes src/${name}.txt has new value\n${readerMode === 'missing-line' ? '' : `D2 yes src/${name}.txt has newline\n`}GRID_END`;
      return [{ id: goal.id, state: 'done', summary: '', reply, sessionId: readerMode === 'same-session' ? 'maker-session' : 'reader-session', answeredBy: [{ provider: 'sim', model: 'reviewer' }] }];
    } },
  });
  assert.deepEqual(made, ['a', 'b']); assert.deepEqual(checked, ['a', 'b']);
  if (readerMode === 'independent') {
    assert.deepEqual([end.agreed, end.said, end.stuck, end.stopped], [2, 0, 0, null]);
    assert.deepEqual(end.agreedBy.map(r => [r.do, r.reader, r.why]), [
      ['Repair src/a.txt.', ['reviewer'], 'D1: src/a.txt has new value; D2: src/a.txt has newline'],
      ['Repair src/b.txt.', ['reviewer'], 'D1: src/b.txt has new value; D2: src/b.txt has newline'],
    ]);
    assert.ok(end.head); assert.deepEqual(['a', 'b'].map(name => git(repo, 'show', `${end.head}:src/${name}.txt`)), ['new a', 'new b']);
    const saved = JSON.parse(readFileSync(join(dir, 'end.json'), 'utf8')) as typeof end;
    assert.deepEqual(saved.agreedBy, end.agreedBy); assert.equal(saved.head, end.head);
  } else {
    assert.deepEqual([end.agreed, end.said, end.agreedBy.length], [0, 2, 0]);
    for (const row of end.read) assert.match(row.why, readerMode === 'same-session' ? /maker conversation cannot read its own work/u : /D2: not answered/u);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-ALONE', title: 'A captain gathers independently checked parts and resumes open work',
  async run(ctx) {
    try {
      const normal = await runJob(join(ctx.universeRoot, 'normal'), false);
      const resumed = await runJob(join(ctx.universeRoot, 'resumed'), true);
      assert.deepEqual(resumed, normal);
      await checkedJob(join(ctx.universeRoot, 'independent'), 'independent');
      await checkedJob(join(ctx.universeRoot, 'same-session'), 'same-session');
      await checkedJob(join(ctx.universeRoot, 'missing-line'), 'missing-line');
      ctx.recorder.event('captain.resumed', { checked: 'two results and the saved end' });
      ctx.recorder.event('captain.independent-check', { checked: 'two parts, four conditions and reader identity' });
      return { ok: true as const };
    } catch (error) { return simWorldFailure('captain checked work or resume failed', String(error instanceof Error ? error.stack : error)); }
  },
}];
