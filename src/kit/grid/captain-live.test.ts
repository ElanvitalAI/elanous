import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captainHere, gather, goalOf, readChunk, type CaptainPorts } from './captain-live.js';
import { envelopeId, type WorkEnvelope } from './envelope.js';
import { memberPiece } from './member.js';

test('captain accepts missing facts and checks every given quotation without a repository lookup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-given-'));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), 'repository content\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
    const question = 'Should we move? Rent is 100. Moving costs 200.';
    const env = memberPiece('decision', { taskId: 'decision', description: 'decide', prompt: 'Advise', subagentType: 'general-purpose', depth: 0 }, 5, question);
    if (typeof env === 'string') throw new Error(env);
    const cases = [
      { name: 'quoted', proof: '"Rent is 100."', answer: 'The question says "Rent is 100."', settled: 'answered' },
      { name: 'missing', proof: 'NO FACTS USED', answer: 'The question does not say what the new rent would be.', settled: 'answered' },
      { name: 'invented', proof: '"Rent is 100."', answer: 'The question says "Moving costs 300."', settled: 'stuck' },
    ];
    for (const c of cases) {
      const dir = join(root, c.name); mkdirSync(dir); const batch = `b-${c.name}`;
      writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch, captain: 'cap', base: git(repo, 'rev-parse', 'HEAD'), places: 1, tries: 1, envelopes: [env] }));
      writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch, captain: 'cap', until: T0 + leaseWindowMs }));
      let calls = 0;
      await captainHere(dir, repo, { now: () => T0, see: async () => new Map(), batch: async goal => {
        calls++;
        return [{ id: goal.id, state: 'done', summary: `GRID_RECEIPT ${envelopeId(env)}\nD1 proven ${c.proof}\nanswer ${c.answer}\nGRID_END` }];
      } });
      const rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { settled: string; why?: string });
      expect({ name: c.name, settled: rows.at(-1)?.settled, calls }).toEqual({ name: c.name, settled: c.settled, calls: 1 });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
import { plainWork } from '../../ux-sim/sim-world/fleet/grid-work-envelope.js';

const T0 = Date.parse('2026-12-25T00:00:00Z');
const leaseWindowMs = 20 * 60 * 1000; // 20-minute lease window for test fixture

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const greenSee: CaptainPorts['see'] = async (_chunk, e) =>
  new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'seen' }]));

const receiptFor = (e: WorkEnvelope): string =>
  [`GRID_RECEIPT ${envelopeId(e)}`, ...e.done.map(d => `${d.id} proven check`), 'GRID_END'].join('\n');

test('the second same-kind captain job names the first job lesson source in its goal', () => {
  const env = plainWork({ do: 'Apply the same-kind repair.', write: ['src/a.ts'], done: [{ id: 'D1', text: 'src/a.ts passes' }] });
  const firstLesson = { kind: env.kind, text: 'rung=normal; keep the receipt visible', evidence: [{ batch: 'first-job', envelope: 'first-envelope', evidence: 'first job completed with a visible receipt' }] };
  const goal = goalOf({ batch: 'second-job', base: '0'.repeat(40) }, [env], undefined, undefined, new Map([[env.kind, [firstLesson]]])).goal;
  expect(goal).toContain('Applied lesson:');
  expect(goal).toContain('"text":"rung=normal; keep the receipt visible"');
  expect(goal).toContain('"sourceJob":"first-job/first-envelope"');
});

test('captainHere does not overwrite captain.json or end.json when lease is missing, expired, or held by another captain', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-live-lease-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'src/a.ts'), 'export const a = 0;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD');

    const env = plainWork({
      do: 'Repair src/a.ts.',
      write: ['src/a.ts'],
      done: [{ id: 'D1', text: 'src/a.ts passes' }],
    });

    // 1. Missing lease.json: must not write captain.json or end.json.
    const missingDir = join(root, 'missing');
    mkdirSync(missingDir, { recursive: true });
    writeFileSync(join(missingDir, 'chunk.json'), JSON.stringify({ batch: 'b1', captain: 'captain-a', base, places: 1, tries: 1, envelopes: [env] }));
    const missingEnd = await captainHere(missingDir, repo, {
      now: () => T0,
      see: greenSee,
      batch: async () => [],
    });
    expect(missingEnd.stopped).toBe('lease-lost');
    expect(existsSync(join(missingDir, 'captain.json'))).toBe(false);
    expect(existsSync(join(missingDir, 'end.json'))).toBe(false);

    // 2. Expired lease: must not write captain.json or end.json.
    const expiredDir = join(root, 'expired');
    mkdirSync(expiredDir, { recursive: true });
    writeFileSync(join(expiredDir, 'chunk.json'), JSON.stringify({ batch: 'b2', captain: 'captain-a', base, places: 1, tries: 1, envelopes: [env] }));
    writeFileSync(join(expiredDir, 'lease.json'), JSON.stringify({ batch: 'b2', captain: 'captain-a', until: T0, turn: 1 }));
    const expiredEnd = await captainHere(expiredDir, repo, {
      now: () => T0,
      see: greenSee,
      batch: async () => [],
    });
    expect(expiredEnd.stopped).toBe('lease-lost');
    expect(existsSync(join(expiredDir, 'captain.json'))).toBe(false);
    expect(existsSync(join(expiredDir, 'end.json'))).toBe(false);

    // 3. Same-folder intruder: captain-b running in captain-a's folder must not clobber captain.json.
    const sharedDir = join(root, 'shared');
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(join(sharedDir, 'chunk.json'), JSON.stringify({ batch: 'b3', captain: 'captain-a', base, places: 1, tries: 1, envelopes: [env] }));
    writeFileSync(join(sharedDir, 'lease.json'), JSON.stringify({ batch: 'b3', captain: 'captain-a', until: T0 + leaseWindowMs, turn: 1 }));

    const wt = join(root, 'wt-a');
    let intruderSeenDuringBatch: { stopped: string | null; done: number } | undefined;
    const endA = await captainHere(sharedDir, repo, {
      now: () => T0,
      see: greenSee,
      batch: async goal => {
        const before = readFileSync(join(sharedDir, 'captain.json'), 'utf8');
        // Intruder tries to run in the SAME folder with chunk.json temporarily claiming captain-b, while lease.json belongs to captain-a.
        const intruderDirChunk = join(sharedDir, 'chunk.json');
        const origChunk = readFileSync(intruderDirChunk, 'utf8');
        writeFileSync(intruderDirChunk, JSON.stringify({ batch: 'b3', captain: 'captain-b', base, places: 1, tries: 1, envelopes: [env] }));
        const intruderEnd = await captainHere(sharedDir, repo, {
          now: () => T0,
          see: greenSee,
          batch: async () => [],
        });
        writeFileSync(intruderDirChunk, origChunk);
        const after = readFileSync(join(sharedDir, 'captain.json'), 'utf8');
        expect(after).toBe(before);
        intruderSeenDuringBatch = { stopped: intruderEnd.stopped, done: intruderEnd.done };

        git(repo, 'worktree', 'add', '-q', '-b', 'branch-a', wt, goal.base);
        writeFileSync(join(wt, 'src/a.ts'), 'export const a = 1;\n');
        git(wt, 'add', '-A');
        const summary = receiptFor(env);
        git(wt, 'commit', '-qm', `fix a\n\n${summary}`);
        const head = git(wt, 'rev-parse', 'HEAD');
        return [{ id: goal.id, state: 'done', summary: `CODE branch-a ${goal.base}..${head}\n${summary}` }];
      },
    });
    expect(intruderSeenDuringBatch).toEqual({ stopped: 'lease-lost', done: 0 });
    expect(endA.stopped).toBeNull();
    expect(endA.done).toBe(1);
    expect(existsSync(join(sharedDir, 'end.json'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('captainHere makes two Elans with different roles, joins them, and equals simple captain on the same job', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-live-elans-'));
  try {
    const setupRepo = (name: string) => {
      const repo = join(root, name);
      mkdirSync(join(repo, 'src'), { recursive: true });
      git(repo, 'init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'src/a.txt'), 'old a\n');
      writeFileSync(join(repo, 'src/b.txt'), 'old b\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-qm', 'base');
      return { repo, base: git(repo, 'rev-parse', 'HEAD') };
    };

    const envA = plainWork({ do: 'Repair src/a.txt.', write: ['src/a.txt'], done: [{ id: 'D1', text: 'a is repaired' }] });
    const envB = plainWork({ do: 'Repair src/b.txt.', write: ['src/b.txt'], done: [{ id: 'D1', text: 'b is repaired' }] });
    const work = [envA, envB];

    const makeBatch = (repo: string, prefix: string, seenGoals: string[]): CaptainPorts['batch'] => {
      let n = 0;
      return async goal => {
        seenGoals.push(goal.goal);
        const idx = work.findIndex(e => goal.goal.includes(envelopeId(e)));
        expect(idx).toBeGreaterThanOrEqual(0);
        const file = idx === 0 ? 'src/a.txt' : 'src/b.txt';
        const val = idx === 0 ? 'repaired a\n' : 'repaired b\n';
        const branch = `${prefix}-${++n}`;
        const wt = join(root, branch);
        git(repo, 'worktree', 'add', '-q', '-b', branch, wt, goal.base);
        writeFileSync(join(wt, file), val);
        git(wt, 'add', '-A');
        const summary = receiptFor(work[idx]!);
        git(wt, 'commit', '-qm', `fix ${file}\n\n${summary}`);
        const head = git(wt, 'rev-parse', 'HEAD');
        return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${head}\n${summary}` }];
      };
    };

    const simple = setupRepo('repo-simple');
    const simpleDir = join(root, 'simple');
    mkdirSync(simpleDir, { recursive: true });
    writeFileSync(join(simpleDir, 'chunk.json'), JSON.stringify({ batch: 'simple-job', captain: 'cap', base: simple.base, places: 1, tries: 1, envelopes: work }));
    writeFileSync(join(simpleDir, 'lease.json'), JSON.stringify({ batch: 'simple-job', captain: 'cap', until: T0 + leaseWindowMs }));
    const simpleGoals: string[] = [];
    const simpleEnd = await captainHere(simpleDir, simple.repo, { now: () => T0, see: greenSee, batch: makeBatch(simple.repo, 'simple', simpleGoals) });

    const elan = setupRepo('repo-elan');
    const elanDir = join(root, 'elan');
    mkdirSync(elanDir, { recursive: true });
    writeFileSync(join(elanDir, 'chunk.json'), JSON.stringify({
      batch: 'elan-job',
      captain: 'cap',
      base: elan.base,
      places: 1,
      tries: 1,
      envelopes: work,
      elans: [
        { role: 'builder', name: 'builder-elan', envelopes: [0] },
        { role: 'fixer', name: 'fixer-elan', envelopes: [1] },
      ],
    }));
    writeFileSync(join(elanDir, 'lease.json'), JSON.stringify({ batch: 'elan-job', captain: 'cap', until: T0 + leaseWindowMs }));
    const elanGoals: string[] = [];
    const elanEnd = await captainHere(elanDir, elan.repo, { now: () => T0, see: greenSee, batch: makeBatch(elan.repo, 'elan', elanGoals) });

    expect(elanGoals.length).toBe(2);
    expect(elanGoals[0]).toContain('Elan (builder-elan): role=builder');
    expect(elanGoals[1]).toContain('Elan (fixer-elan): role=fixer');
    expect(elanEnd.elans?.map(e => e.role)).toEqual(['builder', 'fixer']);
    expect([elanEnd.done, elanEnd.stuck, elanEnd.stopped, elanEnd.left.length]).toEqual([simpleEnd.done, simpleEnd.stuck, simpleEnd.stopped, simpleEnd.left.length]);
    expect(git(elan.repo, 'show', `${elanEnd.head}:src/a.txt`)).toBe(git(simple.repo, 'show', `${simpleEnd.head}:src/a.txt`));
    expect(git(elan.repo, 'show', `${elanEnd.head}:src/b.txt`)).toBe(git(simple.repo, 'show', `${simpleEnd.head}:src/b.txt`));

    // Repeated run does not re-invoke batch.
    const repeatEnd = await captainHere(elanDir, elan.repo, { now: () => T0, see: greenSee, batch: async () => { throw new Error('must not rerun'); } });
    expect(repeatEnd.done).toBe(2);
    expect(repeatEnd.head).toBe(elanEnd.head);

    // Duplicate roles are rejected.
    const badDir = join(root, 'bad');
    mkdirSync(badDir, { recursive: true });
    writeFileSync(join(badDir, 'chunk.json'), JSON.stringify({
      batch: 'bad-job', captain: 'cap', base: elan.base, places: 1, tries: 1, envelopes: work,
      elans: [{ role: 'same' }, { role: 'same' }],
    }));
    expect(() => readChunk(badDir)).toThrow(/distinct roles/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a captain that was replaced writes nothing into the book of the next one; one whose lease only ended still says how far it came', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-live-replaced-'));
  try {
    for (const replaced of [true, false]) {
      const repo = join(root, `repo-${replaced}`), dir = join(root, `chunk-${replaced}`); mkdirSync(repo); mkdirSync(dir);
      git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), 'a\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
      const work = plainWork({ do: 'Repair src/a.txt.', write: ['src/a.txt'], done: [{ id: 'D1', text: 'a is repaired' }] }), lease = (until: number, turn: number) => writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'turns', captain: 'cap', until, turn }));
      writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'turns', captain: 'cap', base: git(repo, 'rev-parse', 'HEAD'), places: 1, tries: 2, envelopes: [work] })); lease(T0 + leaseWindowMs, 1);
      const end = await captainHere(dir, repo, { now: () => T0, see: greenSee, batch: async goal => {
        if (replaced) { lease(T0 + leaseWindowMs, 2); writeFileSync(join(dir, 'captain.json'), JSON.stringify({ run: 'the next one', turn: 2 })); } else lease(T0 - 1, 1);
        return [{ id: goal.id, state: 'failed', summary: 'too late' }];
      } });
      expect(end.stopped).toBe('lease-lost');
      const rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { settled: string }).settled);
      expect(rows.includes('late')).toBe(!replaced);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a join asked for again is the one there is, also a second later; other pieces make another one', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-join-')), repo = join(root, 'repo'), before = process.env.GIT_COMMITTER_DATE;
  try {
    mkdirSync(repo); git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, 'start.txt'), 'start\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start');
    const base = git(repo, 'rev-parse', 'HEAD'), pieces = ['a', 'b', 'c'].map(f => { git(repo, 'checkout', '-q', '-B', `body-${f}`, base); writeFileSync(join(repo, `${f}.txt`), f); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', f); return { envelope: f, head: git(repo, 'rev-parse', 'HEAD') }; });
    const at = (second: number, of: typeof pieces) => { process.env.GIT_COMMITTER_DATE = new Date(T0 + second * 1000).toISOString(); return gather(repo, join(root, 'gather'), { batch: 'fc-1', base }, of); };
    const first = at(0, pieces.slice(0, 2)), again = at(1, pieces.slice(0, 2));
    expect([again.head, again.branch, again.unfit.size]).toEqual([first.head, 'grid/fc-1', 0]);
    const more = at(2, pieces); expect(more.head).not.toBe(first.head); expect(git(repo, 'show', `${more.head}:c.txt`)).toBe('c');
    // A branch that was moved since is not what was joined: the pieces are joined again.
    git(repo, 'update-ref', 'refs/heads/grid/fc-1', base); expect(git(repo, 'show', `${at(3, pieces).head}:c.txt`)).toBe('c');
  } finally { if (before === undefined) delete process.env.GIT_COMMITTER_DATE; else process.env.GIT_COMMITTER_DATE = before; rmSync(root, { recursive: true, force: true }); }
});

test('wingrid open conditions keep member commands isolated and recover safely', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wingrid-open-'));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, 'work.txt'), 'base\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD');
    const envA = plainWork({ do: 'Repair member A.', write: ['work.txt'], done: [{ id: 'D1', text: 'A repaired' }] });
    const envB = plainWork({ do: 'Repair member B.', write: ['work.txt'], done: [{ id: 'D1', text: 'B repaired' }] });
    const makeChunk = (name: string, batch: string, envelopes: WorkEnvelope[]) => {
      const dir = join(root, name); mkdirSync(dir); writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch, captain: 'cap', base, places: 1, tries: 1, envelopes })); writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch, captain: 'cap', until: T0 + leaseWindowMs })); return dir;
    };
    const commands: string[] = [];
    const run = (dir: string, env: WorkEnvelope) => captainHere(dir, repo, { now: () => T0, see: greenSee, batch: async goal => { commands.push(goal.goal); return [{ id: goal.id, state: 'done', summary: receiptFor(env) }]; } });
    const endA = await run(makeChunk('a', 'a-job', [envA]), envA);
    await run(makeChunk('b', 'b-job', [envB]), envB);
    expect(commands.length === 2 && commands[0]!.includes(envelopeId(envA)) && !commands[0]!.includes(envelopeId(envB)) && commands[1]!.includes(envelopeId(envB)) && !commands[1]!.includes(envelopeId(envA))).toBe(true);
    expect(endA.done).toBe(1);

    let repeatCalls = 0;
    const repeat = await captainHere(join(root, 'a'), repo, { now: () => T0, see: greenSee, batch: async () => { repeatCalls++; return []; } });
    expect(repeatCalls === 0 && repeat.done === 1 && repeat.left.length === 0).toBe(true);

    const bad = makeChunk('bad', 'bad-job', [envA, envB]);
    writeFileSync(join(bad, 'chunk.json'), JSON.stringify({ batch: 'bad-job', captain: 'cap', base, places: 1, tries: 1, envelopes: [envA, envB], elans: [{ role: 'same' }, { role: 'same' }] }));
    expect(() => readChunk(bad)).toThrow(/distinct roles/u);

    const cut = makeChunk('cut', 'cut-job', [envA]);
    const cutEnd = await captainHere(cut, repo, { now: () => T0, see: greenSee, batch: async () => { writeFileSync(join(cut, 'lease.json'), JSON.stringify({ batch: 'cut-job', captain: 'other', until: T0 + leaseWindowMs, turn: 2 })); return [{ id: 'ignored', state: 'failed', summary: 'cut' }]; } });
    expect(cutEnd.stopped === 'lease-lost' && cutEnd.done === 0).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('captainHere pins shared writers and settles four bodies as one accepted result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-live-combine-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    for (const file of ['shared-output.txt', 'independent-a.txt', 'independent-b.txt']) writeFileSync(join(repo, 'src', file), 'base\\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD');
    const envelopes = [
      plainWork({ do: 'Write the first shared result.', write: ['src/shared-output.txt'], done: [{ id: 'D1', text: 'the first shared result is present' }] }),
      plainWork({ do: 'Write the second shared result.', write: ['src/shared-output.txt'], done: [{ id: 'D1', text: 'the second shared result is present' }] }),
      plainWork({ do: 'Write independent A.', write: ['src/independent-a.txt'], done: [{ id: 'D1', text: 'independent A is present' }] }),
      plainWork({ do: 'Write independent B.', write: ['src/independent-b.txt'], done: [{ id: 'D1', text: 'independent B is present' }] }),
    ];
    const dir = join(root, 'grid');
    mkdirSync(dir);
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'combine-four', captain: 'captain-a', base, places: 2, tries: 1, envelopes }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'combine-four', captain: 'captain-a', until: T0 + leaseWindowMs }));
    const groups: string[][] = [];
    const end = await captainHere(dir, repo, {
      now: () => T0,
      see: greenSee,
      batch: async goal => {
        const group = envelopes.filter(e => goal.goal.includes(envelopeId(e)));
        groups.push(group.map(e => envelopeId(e)));
        const summary = group.flatMap(e => [`GRID_RECEIPT ${envelopeId(e)}`, ...e.done.map(d => `${d.id} proven check`), 'GRID_END']).join('\n');
        return [{ id: goal.id, state: 'done', summary }];
      },
    });

    expect({
      done: end.done,
      stuck: end.stuck,
      left: end.left.length,
      groups: groups.map(group => group.length).sort((a, b) => a - b),
      sharedCalls: groups.filter(group => group.some(id => id === envelopeId(envelopes[0]!) || id === envelopeId(envelopes[1]!))).length,
    }).toEqual({ done: 4, stuck: 0, left: 0, groups: [1, 1, 1, 1], sharedCalls: 2 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
