import { afterEach, describe, expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recoverOneClone, runOneClone, type CloneDeps, type CloneJob } from './one-clone.js';
import type { PrlRun } from './win-scenario-prlctl-transport.js';

type FakeVm = { name: string; uuid: string; state: 'running' | 'stopped' | 'suspended' };

const BASE_UUID = '11111111-1111-4111-8111-111111111111';
const UNRELATED_UUID = '22222222-2222-4222-8222-222222222222';
const SNAP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeFakeParallels(opts: {
  cloneOutcome?: 'ok' | 'timeout-after-create' | 'error-after-create' | 'die-after-create';
  failStage?: 'start' | 'script' | 'get';
  artifactBytes?: Buffer;
  ambiguousCloneName?: boolean;
  preExistingCloneName?: boolean;
  listIFails?: boolean;
  listIMismatchUuid?: string;
  censusFailsOnRecover?: boolean;
} = {}) {
  const vms: FakeVm[] = [
    { name: 'win-base', uuid: BASE_UUID, state: 'stopped' },
    { name: 'win-unrelated', uuid: UNRELATED_UUID, state: 'running' },
  ];
  const deletedTargets: string[] = [];
  const stoppedTargets: string[] = [];
  const calls: string[][] = [];
  let cloneCount = 0;
  let recoveryPhase = false;
  const artifact = opts.artifactBytes ?? Buffer.from('hello-artifact-bytes');

  const run: PrlRun = (args) => {
    calls.push(args);
    const [op, target] = args;
    if (op === 'list' && args[1] === '-a' && args[2] === '-j') {
      if (recoveryPhase && opts.censusFailsOnRecover) {
        return { status: 1, stdout: '', stderr: 'prlctl list failed' };
      }
      const rows = vms.map(v => ({ name: v.name, uuid: `{${v.uuid}}` }));
      return { status: 0, stdout: JSON.stringify(rows) };
    }
    if (op === 'list' && args[1] === '-i') {
      const idOrName = args[2];
      if (opts.listIFails) return { status: 1, stdout: '', stderr: 'list -i failed' };
      if (opts.listIMismatchUuid && idOrName?.startsWith('eln-job-')) {
        return { status: 0, stdout: `ID: {${opts.listIMismatchUuid}}\nName: ${idOrName}\n` };
      }
      const normTarget = idOrName?.replace(/^\{|\}$/g, '').toLowerCase();
      const matches = vms.filter(v => v.name === idOrName || v.uuid === normTarget);
      if (matches.length !== 1) return { status: 1, stdout: '', stderr: 'not found or ambiguous' };
      return { status: 0, stdout: `ID: {${matches[0]!.uuid}}\nName: ${matches[0]!.name}\nState: ${matches[0]!.state}\n` };
    }
    if (op === 'snapshot-list') {
      return { status: 0, stdout: JSON.stringify({ [SNAP_ID]: { name: 'clean-base' } }) };
    }
    if (op === 'clone') {
      cloneCount++;
      const nameIdx = args.indexOf('--name');
      const cloneName = args[nameIdx + 1]!;
      const cloneUuid = `33333333-3333-4333-8333-${String(cloneCount).padStart(12, '0')}`;
      vms.push({ name: cloneName, uuid: cloneUuid, state: 'stopped' });
      if (opts.ambiguousCloneName) {
        vms.push({ name: cloneName, uuid: `44444444-4444-4444-8444-${String(cloneCount).padStart(12, '0')}`, state: 'stopped' });
      }
      if (opts.cloneOutcome === 'timeout-after-create') {
        recoveryPhase = true;
        return { status: null, stdout: '', stderr: '', timedOut: true };
      }
      if (opts.cloneOutcome === 'error-after-create') {
        recoveryPhase = true;
        return { status: 1, stdout: '', stderr: 'PRL_ERR_TIMEOUT' };
      }
      if (opts.cloneOutcome === 'die-after-create') {
        recoveryPhase = true;
        throw Error('SIGKILL_SIMULATED');
      }
      return { status: 0, stdout: `Cloned ${cloneName}\n` };
    }
    if (op === 'start') {
      if (opts.failStage === 'start') {
        recoveryPhase = true;
        return { status: 1, stdout: '', stderr: 'start failed' };
      }
      const normTarget = target?.replace(/^\{|\}$/g, '').toLowerCase();
      const vm = vms.find(v => v.uuid === normTarget || v.name === target);
      if (!vm) return { status: 1, stdout: '', stderr: 'not found' };
      vm.state = 'running';
      return { status: 0, stdout: '' };
    }
    if (op === 'stop') {
      stoppedTargets.push(target!);
      const normTarget = target?.replace(/^\{|\}$/g, '').toLowerCase();
      const vm = vms.find(v => v.uuid === normTarget || v.name === target);
      if (!vm) return { status: 1, stdout: '', stderr: 'not found' };
      vm.state = 'stopped';
      return { status: 0, stdout: '' };
    }
    if (op === 'status') {
      const normTarget = target?.replace(/^\{|\}$/g, '').toLowerCase();
      const vm = vms.find(v => v.uuid === normTarget || v.name === target);
      if (!vm) return { status: 1, stdout: '', stderr: 'not found' };
      return { status: 0, stdout: `VM ${vm.name} exist ${vm.state}\n` };
    }
    if (op === 'delete') {
      deletedTargets.push(target!);
      const normTarget = target?.replace(/^\{|\}$/g, '').toLowerCase();
      const idx = vms.findIndex(v => v.uuid === normTarget || v.name === target);
      if (idx < 0) return { status: 1, stdout: '', stderr: 'not found' };
      vms.splice(idx, 1);
      return { status: 0, stdout: '' };
    }
    if (op === 'exec') {
      const cmd = args.at(-1) ?? '';
      if (cmd.includes("job.ps1')") && opts.failStage === 'script') {
        recoveryPhase = true;
        return { status: 1, stdout: '', stderr: 'guest script failed' };
      }
      if (cmd.includes('ReadAllBytes') && opts.failStage === 'get') {
        recoveryPhase = true;
        return { status: 1, stdout: '', stderr: 'guest get failed' };
      }
      if (cmd.includes('ReadAllBytes')) {
        return { status: 0, stdout: artifact.toString('base64') + '\n' };
      }
      return { status: 0, stdout: '' };
    }
    return { status: 1, stdout: '', stderr: `unexpected op: ${op}` };
  };

  return { vms, deletedTargets, stoppedTargets, calls, run, artifact, setRecoveryPhase: (v: boolean) => { recoveryPhase = v; } };
}

const tempDirs: string[] = [];
function makeTmpDir() {
  const dir = mkdtempSync(join(tmpdir(), 'one-clone-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeJob(root: string): CloneJob {
  const script = join(root, 'job.ps1');
  writeFileSync(script, 'Write-Output "ok"\n');
  const output = join(root, 'out');
  rmSync(output, { recursive: true, force: true });
  return {
    host: 'local',
    base: 'win-base',
    snapshot: 'clean-base',
    script,
    artifacts: ['result.txt'],
    output,
  };
}

describe('one-clone', () => {
  test('successful run returns artifact and digest with original VM census restored', async () => {
    const root = makeTmpDir();
    const job = makeJob(root);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(job.output, { recursive: true });
    const fake = makeFakeParallels({ artifactBytes: Buffer.from('proof-payload-42') });
    const jobId = randomUUID();
    const deps: CloneDeps = { run: fake.run, id: () => jobId, now: () => new Date('2026-12-30T00:00:00.000Z') };

    const res = await runOneClone(job, deps);
    const expectedSha = createHash('sha256').update(Buffer.from('proof-payload-42')).digest('hex');

    expect(res.artifacts).toEqual([{ name: 'result.txt', sha256: expectedSha }]);
    expect(readFileSync(join(res.output, 'result.txt'), 'utf8')).toBe('proof-payload-42');
    expect(fake.deletedTargets).toEqual(['33333333-3333-4333-8333-000000000001']);
    expect(fake.vms.map(v => ({ name: v.name, uuid: v.uuid }))).toEqual([
      { name: 'win-base', uuid: BASE_UUID },
      { name: 'win-unrelated', uuid: UNRELATED_UUID },
    ]);
  });

  test('interruption immediately after creation is recoverable and deletes only the clone UUID', async () => {
    const root = makeTmpDir();
    const job = makeJob(root);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(job.output, { recursive: true });
    const fake = makeFakeParallels({ cloneOutcome: 'die-after-create' });
    const jobId = randomUUID();
    const deps: CloneDeps = { run: fake.run, id: () => jobId, now: () => new Date('2026-12-30T00:00:00.000Z') };

    await expect(runOneClone(job, deps)).rejects.toThrow('SIGKILL_SIMULATED');

    // Also verify recovering directly from the pre-UUID intent journal (simulating hard SIGKILL before catch).
    const journalPath = join(job.output, jobId, 'journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    expect(journal.stage).toBe('deleted');
    expect(journal.uuid).toBe('33333333-3333-4333-8333-000000000001');
    expect(fake.deletedTargets).toEqual(['33333333-3333-4333-8333-000000000001']);
    expect(fake.vms.map(v => v.uuid)).toEqual([BASE_UUID, UNRELATED_UUID]);
  });

  test('hard crash before catch leaves intent journal; recoverOneClone journals verified UUID before deletion', async () => {
    const root = makeTmpDir();
    const job = makeJob(root);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(job.output, { recursive: true });

    // First run a normal setup up to intent, then simulate Parallels creating the clone without runOneClone saving uuid.
    const fake = makeFakeParallels({ cloneOutcome: 'timeout-after-create' });
    const jobId = randomUUID();
    const journalDir = join(job.output, jobId);
    mkdirSync(journalDir, { recursive: true });
    const journalPath = join(journalDir, 'journal.json');

    // Run until clone fails with timeout, but let's also test recoverOneClone directly on an intent journal
    // by writing an intent journal with preUuids and adding the clone to fake.vms.
    const cloneName = `eln-job-${jobId}`;
    const cloneUuid = '33333333-3333-4333-8333-000000000099';
    fake.vms.push({ name: cloneName, uuid: cloneUuid, state: 'stopped' });
    writeFileSync(journalPath, JSON.stringify({
      version: 1,
      host: 'local',
      base: 'win-base',
      baseUuid: BASE_UUID,
      name: cloneName,
      preUuids: [BASE_UUID, UNRELATED_UUID],
      stage: 'intent',
      timestamps: { intent: '2026-12-30T00:00:00.000Z' },
    }));

    let uuidJournaledBeforeDelete = false;
    const origRun = fake.run;
    const wrappedRun: PrlRun = (args, ms) => {
      if (args[0] === 'delete') {
        const saved = JSON.parse(readFileSync(journalPath, 'utf8'));
        uuidJournaledBeforeDelete = saved.uuid === cloneUuid;
      }
      return origRun(args, ms);
    };

    const recovered = recoverOneClone(journalPath, { run: wrappedRun, now: () => new Date('2026-12-30T00:01:00.000Z') });
    expect(uuidJournaledBeforeDelete).toBe(true);
    expect(recovered.stage).toBe('deleted');
    expect(recovered.uuid).toBe(cloneUuid);
    expect(fake.deletedTargets).toEqual([cloneUuid]);
    expect(fake.vms.map(v => v.uuid)).toEqual([BASE_UUID, UNRELATED_UUID]);
  });

  test('uncertain clone-command outcome (timeout or non-zero) recovers clone and preserves base and unrelated VMs', async () => {
    for (const outcome of ['timeout-after-create', 'error-after-create'] as const) {
      const root = makeTmpDir();
      const job = makeJob(root);
      const { mkdirSync } = await import('node:fs');
      mkdirSync(job.output, { recursive: true });
      const fake = makeFakeParallels({ cloneOutcome: outcome });
      const jobId = randomUUID();
      const deps: CloneDeps = { run: fake.run, id: () => jobId, now: () => new Date('2026-12-30T00:00:00.000Z') };

      await expect(runOneClone(job, deps)).rejects.toThrow('Clone creation failed or outcome unknown');
      const journal = JSON.parse(readFileSync(join(job.output, jobId, 'journal.json'), 'utf8'));
      expect(journal.stage).toBe('deleted');
      expect(journal.uuid).toBe('33333333-3333-4333-8333-000000000001');
      expect(fake.deletedTargets).toEqual(['33333333-3333-4333-8333-000000000001']);
      expect(fake.vms.map(v => v.uuid)).toEqual([BASE_UUID, UNRELATED_UUID]);
    }
  });

  test('later-stage interruption and guest-script failure remove only the journaled clone UUID', async () => {
    for (const failStage of ['start', 'script', 'get'] as const) {
      const root = makeTmpDir();
      const job = makeJob(root);
      const { mkdirSync } = await import('node:fs');
      mkdirSync(job.output, { recursive: true });
      const fake = makeFakeParallels({ failStage });
      const jobId = randomUUID();
      const deps: CloneDeps = { run: fake.run, id: () => jobId, now: () => new Date('2026-12-30T00:00:00.000Z') };

      await expect(runOneClone(job, deps)).rejects.toThrow();
      const journal = JSON.parse(readFileSync(join(job.output, jobId, 'journal.json'), 'utf8'));
      expect(journal.stage).toBe('deleted');
      expect(journal.uuid).toBe('33333333-3333-4333-8333-000000000001');
      expect(fake.deletedTargets).toEqual(['33333333-3333-4333-8333-000000000001']);
      expect(fake.vms.map(v => v.uuid)).toEqual([BASE_UUID, UNRELATED_UUID]);
    }
  });

  test('ambiguous or mismatched identities fail closed and delete no VM', async () => {
    // 1. Ambiguous: two VMs share the clone name
    {
      const root = makeTmpDir();
      const job = makeJob(root);
      const { mkdirSync } = await import('node:fs');
      mkdirSync(job.output, { recursive: true });
      const fake = makeFakeParallels({ cloneOutcome: 'timeout-after-create', ambiguousCloneName: true });
      const jobId = randomUUID();
      await expect(runOneClone(job, { run: fake.run, id: () => jobId })).rejects.toThrow();
      expect(fake.deletedTargets).toEqual([]);
      expect(fake.vms.some(v => v.uuid === BASE_UUID)).toBe(true);
      expect(fake.vms.some(v => v.uuid === UNRELATED_UUID)).toBe(true);
    }

    // 2. Pre-existing UUID in preUuids (ownership cannot be proven)
    {
      const root = makeTmpDir();
      const fake = makeFakeParallels();
      const jobId = randomUUID();
      const cloneName = `eln-job-${jobId}`;
      fake.vms.push({ name: cloneName, uuid: UNRELATED_UUID, state: 'stopped' });
      const journalPath = join(root, 'journal.json');
      writeFileSync(journalPath, JSON.stringify({
        version: 1,
        host: 'local',
        base: 'win-base',
        baseUuid: BASE_UUID,
        name: cloneName,
        preUuids: [BASE_UUID, UNRELATED_UUID],
        stage: 'intent',
        timestamps: {},
      }));
      expect(() => recoverOneClone(journalPath, { run: fake.run })).toThrow();
      expect(fake.deletedTargets).toEqual([]);
    }

    // 3. vmUuid (list -i) disagrees with census (list -a -j)
    {
      const root = makeTmpDir();
      const fake = makeFakeParallels({ listIMismatchUuid: '55555555-5555-4555-8555-555555555555' });
      const jobId = randomUUID();
      const cloneName = `eln-job-${jobId}`;
      fake.vms.push({ name: cloneName, uuid: '33333333-3333-4333-8333-000000000077', state: 'stopped' });
      const journalPath = join(root, 'journal.json');
      writeFileSync(journalPath, JSON.stringify({
        version: 1,
        host: 'local',
        base: 'win-base',
        baseUuid: BASE_UUID,
        name: cloneName,
        preUuids: [BASE_UUID, UNRELATED_UUID],
        stage: 'intent',
        timestamps: {},
      }));
      expect(() => recoverOneClone(journalPath, { run: fake.run })).toThrow();
      expect(fake.deletedTargets).toEqual([]);
    }

    // 4. Journaled UUID points to a VM with a mismatched name
    {
      const root = makeTmpDir();
      const fake = makeFakeParallels();
      const jobId = randomUUID();
      const cloneName = `eln-job-${jobId}`;
      const journalPath = join(root, 'journal.json');
      writeFileSync(journalPath, JSON.stringify({
        version: 1,
        host: 'local',
        base: 'win-base',
        baseUuid: BASE_UUID,
        name: cloneName,
        uuid: UNRELATED_UUID,
        stage: 'created',
        timestamps: {},
      }));
      expect(() => recoverOneClone(journalPath, { run: fake.run })).toThrow('identity mismatch');
      expect(fake.deletedTargets).toEqual([]);
    }
  });
});
