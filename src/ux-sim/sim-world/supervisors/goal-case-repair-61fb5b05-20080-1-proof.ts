// GOAL-CASE-REPAIR-61FB5B05-20080-1-PROOF — Interrupted clone creation is recoverable without deleting unrelated VMs
import { createHash, randomUUID } from 'node:crypto';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recoverOneClone, runOneClone, type CloneDeps } from '../../../land-graph/one-clone.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type FakeVm = { name: string; uuid: string; state: 'running' | 'stopped' };
const BASE_UUID = '11111111-1111-4111-8111-111111111111';
const UNRELATED_UUID = '22222222-2222-4222-8222-222222222222';
const SNAP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeDevice(opts: {
  cloneOutcome?: 'ok' | 'timeout-after-create';
  failScript?: boolean;
  ambiguousCloneName?: boolean;
  censusFails?: boolean;
} = {}) {
  const vms: FakeVm[] = [
    { name: 'win-base', uuid: BASE_UUID, state: 'stopped' },
    { name: 'win-unrelated', uuid: UNRELATED_UUID, state: 'running' },
  ];
  const deletedTargets: string[] = [];
  let cloneSeq = 0;
  let afterClone = false;
  const payload = Buffer.from('sim-artifact-61fb5b05');

  const run: PrlRun = (args) => {
    const [op, target] = args;
    if (op === 'list' && args[1] === '-a' && args[2] === '-j') {
      if (afterClone && opts.censusFails) return { status: 1, stdout: '', stderr: 'census error' };
      return { status: 0, stdout: JSON.stringify(vms.map(v => ({ name: v.name, uuid: `{${v.uuid}}` }))) };
    }
    if (op === 'list' && args[1] === '-i') {
      const idOrName = args[2];
      const normTarget = idOrName?.replace(/^\{|\}$/g, '').toLowerCase();
      const matches = vms.filter(v => v.name === idOrName || v.uuid === normTarget);
      if (matches.length !== 1) return { status: 1, stdout: '', stderr: 'not found' };
      return { status: 0, stdout: `ID: {${matches[0]!.uuid}}\nName: ${matches[0]!.name}\nState: ${matches[0]!.state}\n` };
    }
    if (op === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ [SNAP_ID]: { name: 'clean-base' } }) };
    if (op === 'clone') {
      cloneSeq++;
      const name = args[args.indexOf('--name') + 1]!;
      const cloneUuid = `33333333-3333-4333-8333-${String(cloneSeq).padStart(12, '0')}`;
      vms.push({ name, uuid: cloneUuid, state: 'stopped' });
      if (opts.ambiguousCloneName) {
        vms.push({ name, uuid: `44444444-4444-4444-8444-${String(cloneSeq).padStart(12, '0')}`, state: 'stopped' });
      }
      afterClone = true;
      if (opts.cloneOutcome === 'timeout-after-create') return { status: null, stdout: '', timedOut: true };
      return { status: 0, stdout: '' };
    }
    if (op === 'start') {
      const normTarget = target?.replace(/^\{|\}$/g, '').toLowerCase();
      const vm = vms.find(v => v.uuid === normTarget);
      if (!vm) return { status: 1, stdout: '' };
      vm.state = 'running';
      return { status: 0, stdout: '' };
    }
    if (op === 'stop') {
      const normTarget = target?.replace(/^\{|\}$/g, '').toLowerCase();
      const vm = vms.find(v => v.uuid === normTarget);
      if (!vm) return { status: 1, stdout: '' };
      vm.state = 'stopped';
      return { status: 0, stdout: '' };
    }
    if (op === 'status') {
      const normTarget = target?.replace(/^\{|\}$/g, '').toLowerCase();
      const vm = vms.find(v => v.uuid === normTarget);
      return vm ? { status: 0, stdout: `VM ${vm.name} exist ${vm.state}\n` } : { status: 1, stdout: '' };
    }
    if (op === 'delete') {
      deletedTargets.push(target!);
      const normTarget = target?.replace(/^\{|\}$/g, '').toLowerCase();
      const idx = vms.findIndex(v => v.uuid === normTarget);
      if (idx < 0) return { status: 1, stdout: '' };
      vms.splice(idx, 1);
      return { status: 0, stdout: '' };
    }
    if (op === 'exec') {
      const cmd = args.at(-1) ?? '';
      if (cmd.includes("job.ps1')") && opts.failScript) return { status: 1, stdout: '', stderr: 'script failed' };
      if (cmd.includes('ReadAllBytes')) return { status: 0, stdout: payload.toString('base64') + '\n' };
      return { status: 0, stdout: '' };
    }
    return { status: 1, stdout: '' };
  };

  return { vms, deletedTargets, run, payload };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-61FB5B05-20080-1-PROOF',
    title: 'Interrupted clone creation is recoverable without deleting unrelated VMs',
    async run(ctx) {
      const script = join(ctx.universeRoot, 'job.ps1');
      writePs1File(script, 'Write-Output "ok"\n');

      // C1: Uncertain clone-command outcome (timeout after creation) is recovered without deleting base/unrelated VMs
      {
        const outDir = join(ctx.universeRoot, 'c1-out');
        mkdirSync(outDir, { recursive: true });
        const dev = makeDevice({ cloneOutcome: 'timeout-after-create' });
        const jobId = randomUUID();
        const deps: CloneDeps = { run: dev.run, id: () => jobId, now: () => new Date('2026-12-30T00:00:00.000Z') };
        let threw = false;
        try {
          await runOneClone({ host: 'local', base: 'win-base', snapshot: 'clean-base', script, artifacts: ['result.txt'], output: outDir }, deps);
        } catch {
          threw = true;
        }
        const journal = JSON.parse(readFileSync(join(outDir, jobId, 'journal.json'), 'utf8'));
        const censusUuids = dev.vms.map(v => v.uuid);
        ctx.recorder.event('c1-uncertain-clone', { threw, stage: journal.stage, uuid: journal.uuid, deleted: dev.deletedTargets, censusUuids });
        if (!threw || journal.stage !== 'deleted' || journal.uuid !== '33333333-3333-4333-8333-000000000001' ||
            dev.deletedTargets.length !== 1 || dev.deletedTargets[0] !== '33333333-3333-4333-8333-000000000001' ||
            censusUuids.join(',') !== `${BASE_UUID},${UNRELATED_UUID}`) {
          return simWorldFailure('C1: uncertain clone creation not recovered cleanly', 'interrupted creation recovered without a leftover clone');
        }
      }

      // W1: Guest-script failure deletes only the journaled clone UUID and preserves base + unrelated VMs
      {
        const outDir = join(ctx.universeRoot, 'w1-out');
        mkdirSync(outDir, { recursive: true });
        const dev = makeDevice({ failScript: true });
        const jobId = randomUUID();
        let threw = false;
        try {
          await runOneClone({ host: 'local', base: 'win-base', snapshot: 'clean-base', script, artifacts: ['result.txt'], output: outDir }, { run: dev.run, id: () => jobId });
        } catch {
          threw = true;
        }
        const journal = JSON.parse(readFileSync(join(outDir, jobId, 'journal.json'), 'utf8'));
        const censusUuids = dev.vms.map(v => v.uuid);
        ctx.recorder.event('w1-guest-failure', { threw, stage: journal.stage, deleted: dev.deletedTargets, censusUuids });
        if (!threw || journal.stage !== 'deleted' || dev.deletedTargets.length !== 1 ||
            dev.deletedTargets[0] !== '33333333-3333-4333-8333-000000000001' ||
            censusUuids.join(',') !== `${BASE_UUID},${UNRELATED_UUID}`) {
          return simWorldFailure('W1: guest-script failure recovery did not preserve census', 'guest failure deletes only clone UUID');
        }
      }

      // W2: Ambiguous or unreadable ownership fails closed and deletes no VM
      {
        const outDir = join(ctx.universeRoot, 'w2-out');
        mkdirSync(outDir, { recursive: true });
        const dev = makeDevice({ cloneOutcome: 'timeout-after-create', ambiguousCloneName: true });
        const jobId = randomUUID();
        let threw = false;
        try {
          await runOneClone({ host: 'local', base: 'win-base', snapshot: 'clean-base', script, artifacts: ['result.txt'], output: outDir }, { run: dev.run, id: () => jobId });
        } catch {
          threw = true;
        }
        ctx.recorder.event('w2-ambiguous-fail-closed', { threw, deleted: dev.deletedTargets, vmCount: dev.vms.length });
        if (!threw || dev.deletedTargets.length !== 0 || !dev.vms.some(v => v.uuid === BASE_UUID) || !dev.vms.some(v => v.uuid === UNRELATED_UUID)) {
          return simWorldFailure('W2: ambiguous identity was not fail-closed', 'ambiguous identity deletes no VM');
        }

        // Also verify pre-existing UUID in preUuids fails closed on recoverOneClone
        const jPath = join(ctx.universeRoot, 'w2-preexisting-journal.json');
        const preId = randomUUID();
        const dev2 = makeDevice();
        dev2.vms.push({ name: `eln-job-${preId}`, uuid: UNRELATED_UUID, state: 'stopped' });
        // ps1-encoding: not-ps1 the journal fixture is JSON
        writeFileSync(jPath, JSON.stringify({
          version: 1, host: 'local', base: 'win-base', baseUuid: BASE_UUID,
          name: `eln-job-${preId}`, preUuids: [BASE_UUID, UNRELATED_UUID], stage: 'intent', timestamps: {},
        }));
        let preThrew = false;
        try { recoverOneClone(jPath, { run: dev2.run }); } catch { preThrew = true; }
        if (!preThrew || dev2.deletedTargets.length !== 0) {
          return simWorldFailure('W2: pre-existing UUID in preUuids was not fail-closed', 'mismatched identity deletes no VM');
        }
      }

      // W3: Successful run returns artifact and sha256 digest with clone removed and original census restored
      {
        const outDir = join(ctx.universeRoot, 'w3-out');
        mkdirSync(outDir, { recursive: true });
        const dev = makeDevice({ cloneOutcome: 'ok' });
        const jobId = randomUUID();
        const res = await runOneClone({ host: 'local', base: 'win-base', snapshot: 'clean-base', script, artifacts: ['result.txt'], output: outDir }, { run: dev.run, id: () => jobId });
        const expectedDigest = createHash('sha256').update(Buffer.from('sim-artifact-61fb5b05')).digest('hex');
        const censusUuids = dev.vms.map(v => v.uuid);
        ctx.recorder.event('w3-success', { artifacts: res.artifacts, deleted: dev.deletedTargets, censusUuids });
        if (res.artifacts.length !== 1 || res.artifacts[0]!.name !== 'result.txt' || res.artifacts[0]!.sha256 !== expectedDigest ||
            dev.deletedTargets.length !== 1 || dev.deletedTargets[0] !== '33333333-3333-4333-8333-000000000001' ||
            censusUuids.join(',') !== `${BASE_UUID},${UNRELATED_UUID}`) {
          return simWorldFailure('W3: successful clone run did not return expected digest or restore census', 'artifact + digest + restored census');
        }
      }

      return { ok: true };
    },
  },
];
