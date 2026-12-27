import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captainHere, goalOf, readChunk, runCaptainUnionStep, type CaptainPorts } from './captain-live.js';
import { envelopeId, type WorkEnvelope } from './envelope.js';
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

test('captain union opens exactly once after three improving real jobs and retries transient availability', async () => {
  const attempts: number[] = [];
  const waits: string[] = [];
  const result = await runCaptainUnionStep({ id: 'union-step' }, [
    { id: 'job-1', run: () => ({ state: 'passed' as const, improved: true, record: 'job-1 validation record' }) },
    { id: 'job-2', run: attempt => { attempts.push(attempt); return attempt === 1 ? { state: 'waiting' as const, record: 'brain relay saturated' } : { state: 'passed' as const, improved: true, record: 'job-2 validation record' }; } },
    { id: 'job-3', run: () => ({ state: 'passed' as const, improved: true, record: 'job-3 validation record' }) },
  ], async attempt => { waits.push(attempt.state); });
  expect(result.open).toBe(true);
  expect(result.openedNow).toBe(true);
  expect(result.consecutivePasses).toBe(3);
  expect(result.reason).toContain('validation record: job-1 validation record | job-2 validation record | job-3 validation record');
  expect(attempts).toEqual([1, 2]);
  expect(result.open && result.consecutivePasses === 3 && attempts.join(',') === '1,2' && waits.join(',') === 'waiting').toBe(true);
  const repeat = await runCaptainUnionStep({ id: 'union-step', alreadyOpen: true }, []);
  expect(repeat.openedNow).toBe(false);
  expect(repeat.reason).toContain('not opened again');
});

test('captain union resets the pass count after one failed job', async () => {
  const result = await runCaptainUnionStep({ id: 'union-step' }, [
    { id: 'job-1', run: () => ({ state: 'passed' as const, improved: true, record: 'job-1 passed' }) },
    { id: 'job-2', run: () => ({ state: 'failed' as const, record: 'job-2 failed' }) },
    { id: 'job-3', run: () => ({ state: 'passed' as const, improved: true, record: 'job-3 passed' }) },
    { id: 'job-4', run: () => ({ state: 'passed' as const, improved: true, record: 'job-4 passed' }) },
  ]);
  expect(result.open).toBe(false);
  expect(result.consecutivePasses).toBe(2);
  expect(result.reason).toContain('pass count is 2');
});

test('captain union keeps a non-improving step closed with no use shown', async () => {
  const result = await runCaptainUnionStep({ id: 'union-step' }, [1, 2, 3].map(n => ({
    id: `job-${n}`,
    run: () => ({ state: 'passed' as const, improved: false, record: `job-${n} validation record` }),
  })));
  expect(result.open).toBe(false);
  expect(result.consecutivePasses).toBe(3);
  expect(result.reason).toContain('no use shown');
});

test('captain union retries a lost server without changing the validation result', async () => {
  let attempts = 0;
  const result = await runCaptainUnionStep({ id: 'union-step' }, [1, 2, 3].map(n => ({
    id: `job-${n}`,
    run: () => {
      attempts++;
      return attempts === 2
        ? { state: 'server-lost' as const, record: 'server lost during validation' }
        : { state: 'passed' as const, improved: true, record: `job-${n} validation record` };
    },
  })));
  expect(result.open).toBe(true);
  expect(result.validations).toHaveLength(3);
  expect(result.reason).not.toContain('server lost during validation');
});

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
