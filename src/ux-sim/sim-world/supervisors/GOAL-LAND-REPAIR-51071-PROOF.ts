import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGateRunner, partialFailuresOf, type GateRunner } from '../../../../scripts/release-loop/gate-node.js';
import { PodPoolScheduler } from '../../../task-orchestrator/surfaces/pod-pool.js';
import type { RunPodCommandOptions } from '../../../task-orchestrator/surfaces/pod-command-job.js';
import { classifyPregateRed } from '../../../kit/fleet-conductor/pregate-red.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51071-PROOF',
  title: 'Pod JUnit and text-only timeout attribution',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'gate-repair-proof');
    mkdirSync(root, { recursive: true });
    const file = 'src/proof.test.ts';
    const command: GateRunner['command'] = async (cmd, args) => {
      if (cmd === 'rg') return { rc: 1, output: '' };
      if (cmd === 'git' && args[0] === 'rev-parse') return { rc: 0, output: 'c'.repeat(40) };
      if (cmd === 'git' && args[0] === 'ls-files') return { rc: 0, output: file };
      return { rc: 0, output: '' };
    };
    let job = 0;
    const pod = async (o: RunPodCommandOptions) => {
      const dir = join(root, `job-${job++}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'install.rc'), '0\n');
      writeFileSync(join(dir, 'part-0.log'), '.F\n1 pass\n1 fail\nRan 2 tests across 1 files.\n');
      writeFileSync(join(dir, 'part-0.rc'), '1\n');
      writeFileSync(join(dir, 'part-0.junit.xml'), `<testsuites><testsuite name="${file}" file="${file}"><testcase name="broken" file="${file}"><failure message="failed"/></testcase></testsuite></testsuites>`);
      return { exitCode: 0, artifactsDir: dir, job: o.name! };
    };
    const runner = createGateRunner(root, undefined, command, pod, new PodPoolScheduler([{ context: 'fixture', capacity: 2, k3dCluster: 'test' }]), undefined,
      { podImageDigest: () => `sha256:${'a'.repeat(64)}` });
    const run = await runner.sweep(root, join(root, 'logs'), { pool: 'fixture', shards: 1 });
    const ids = partialFailuresOf([{ ...run, files: 1 }]).failures;
    const raw = `${file}:\n(fail) slow [1ms]\n^ this test timed out after 1ms.\n\n1 tests failed:\n(fail) slow [1ms]\n\n0 pass\n1 fail\nRan 1 test across 1 file.\n`;
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const receipt = JSON.stringify({ pr: 1, head: 'head', status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }], rawSha256: { 'focused.raw': sha(raw) } });
    const result = { rc: run.rc, ids, timeout: classifyPregateRed(sha(receipt), receipt, raw, 1, 'head'), unreadable: classifyPregateRed('bad', receipt, raw, 1, 'head') };
    ctx.recorder.event('gate-repair-proof', result);
    return run.rc === 1 && ids.length === 1 && ids[0] === `${file} > broken` && result.timeout === 'timeout-only' && result.unreadable === 'unreadable'
      ? { ok: true } : { ok: false, reason: 'Gate attribution did not preserve evidence', diff: JSON.stringify(result) };
  },
}];
