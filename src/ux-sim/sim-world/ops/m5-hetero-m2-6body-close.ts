// M5-HETERO-M2-6BODY-CLOSE — Six-body parity requires 6/6 verified bodies and two distinct remote hostnames.
// Drives the REAL scripts/body-parity.ts (verifyBody, parity), body-handler (createBodyHandler, capGuardedMissionDoor,
// graphSubagentDoor), hetero-body contract, and graphs/work/body-parity.yaml against fake host devices in ctx.universeRoot.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const machineId = (host: string) => createHash('md5').update(host).digest('hex');
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bodies, parity, verifyBody } from '../../../../scripts/body-parity.js';
import { capGuardedMissionDoor, createBodyHandler, graphSubagentDoor, loadBodyHandlerPolicy, type BodyDoor } from '../../../graph-runner/body-handler.js';
import { loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { GrokProvider } from '../../../llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_BODIES = ['agy', 'child-harness', 'claude-acp', 'codex', 'grok', 'subagent'] as const;
const EXPECTED_DOORS = {
  codex: 'mission',
  'claude-acp': 'acp',
  agy: 'mission',
  subagent: 'subagent',
  'child-harness': 'fleet-child-harness',
  grok: 'mission',
} as const;
const COORDINATOR_HOST = 'coord.sim';
const REMOTE_HOSTS = ['remote-alpha.sim', 'remote-beta.sim'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-HETERO-M2-6BODY-CLOSE',
    title: 'Six-body parity requires 6/6 verified bodies and two distinct remote hostnames',
    engines: ['graph'],
    async run(ctx) {
      const root = ctx.universeRoot;
      const devicesDir = join(root, 'devices');
      mkdirSync(devicesDir, { recursive: true });
      const remoteOrder = ctx.seed % 2 === 0 ? [REMOTE_HOSTS[1], REMOTE_HOSTS[0]] : [REMOTE_HOSTS[0], REMOTE_HOSTS[1]];
      writeFileSync(join(devicesDir, 'hosts.json'), JSON.stringify({ coordinator: COORDINATOR_HOST, remote: remoteOrder }));

      // 1. Contract & policy check: all 6 expected bodies are registered with their expected doors.
      assert.deepEqual([...bodies].sort(), [...EXPECTED_BODIES]);
      const contract = loadHeteroBodyContract();
      const policy = loadBodyHandlerPolicy();
      for (const [body, door] of Object.entries(EXPECTED_DOORS)) {
        assert.equal(contract.doors[body], door, `door mismatch for ${body}`);
        assert.ok(policy.bodies[body], `missing copilot-goal policy row for ${body}`);
      }

      // 2. Quota-exhausted guard + reset resume on mission door (E1 edge).
      let grokQuota: 'exhausted' | 'usable' = 'exhausted';
      const calls: string[] = [];
      const missionBase: BodyDoor = async (req) => {
        assert.ok(req.handoffRef);
        assert.equal(req.focusedTest, 'parity.test.ts');
        assert.match(req.goal, /bun test \.\/parity\.test\.ts/);
        calls.push(req.body);
        return { ended: 'ok', text: 'PASS' };
      };
      const door: BodyDoor = async (req) => {
        assert.ok(req.handoffRef);
        assert.equal(req.focusedTest, 'parity.test.ts');
        assert.match(req.goal, /bun test \.\/parity\.test\.ts/);
        calls.push(req.body);
        return { ended: 'ok', text: 'PASS' };
      };
      const subagent = graphSubagentDoor(async (args, opts) => {
        assert.equal(args.isolation, 'cwd');
        assert.ok(opts.cwd && String(args.prompt).includes('Work in this folder: ' + opts.cwd));
        await assert.rejects(opts.dispatchTool!('Bash', { command: 'bun test' }), /Only the focused test/);
        assert.equal(await opts.dispatchTool!('Bash', { command: 'bun test ./parity.test.ts' }), 'PASS');
        calls.push('subagent');
        return { output: 'PASS' };
      }, GrokProvider, {}, () => 0);

      const handler = createBodyHandler({
        installed: () => true,
        doors: {
          mission: capGuardedMissionDoor(missionBase, (body) => (body === 'grok' ? grokQuota : 'usable')),
          acp: door,
          subagent,
          'fleet-child-harness': door,
        },
      });

      const exhaustedGrok = await verifyBody(root, 'grok', { handler, host: remoteOrder[1], machineId: machineId(remoteOrder[1]) });
      assert.equal(exhaustedGrok.status, 'failed', 'exhausted quota must prevent grok verification');
      grokQuota = 'usable';

      // 3. Six-body run across coordinator and two distinct remote hosts.
      const hostForBody: Record<string, string> = {
        codex: COORDINATOR_HOST,
        'claude-acp': COORDINATOR_HOST,
        agy: remoteOrder[0],
        subagent: COORDINATOR_HOST,
        'child-harness': remoteOrder[0],
        grok: remoteOrder[1],
      };
      const ids: string[] = [];
      for (const body of EXPECTED_BODIES) {
        const run = await verifyBody(root, body, { handler, host: hostForBody[body]!, machineId: machineId(hostForBody[body]!) });
        if (run.status !== 'done') {
          return simWorldFailure(`Body ${body} failed verification`, `status=${run.status}`);
        }
        ids.push(run.runId);
      }

      assert.deepEqual([...calls].sort(), [...EXPECTED_BODIES]);
      const check = (runs: string[]) => parity(root, runs, { coordinator: COORDINATOR_HOST, machineId: machineId(COORDINATOR_HOST) });
      const report = check(ids);
      assert.equal(report.ok, true);
      assert.deepEqual(report.missing, []);
      assert.equal(report.remoteChild, true);
      assert.equal(report.rows.length, 6);
      assert.deepEqual([...report.hosts].sort(), ['remote-alpha.sim', 'remote-beta.sim']);

      // 4. Negative / falsification checks:
      // 4a. Simulation runs cannot pass the live parity check.
      assert.equal(parity(root, ids).rows.length, 0);
      assert.equal(parity(root, ids).ok, false);

      // 4b. Missing any 1 of 6 bodies (5/6) fails parity.
      for (const id of ids) {
        const five = ids.filter((other) => other !== id);
        assert.equal(check([...five, five[0]!]).ok, false);
      }

      // 4c. Single remote host fails parity.
      const grokOnFirstRemote = await verifyBody(root, 'grok', { handler, host: remoteOrder[0], machineId: machineId(remoteOrder[0]) });
      const without = (name: string) => report.rows.filter((r) => r.body !== name).map((r) => r.runId);
      assert.equal(check([...without('grok'), grokOnFirstRemote.runId]).ok, false);

      // 4d. Child harness running only on coordinator fails parity (even with 2 remote hosts on other bodies).
      const localChild = await verifyBody(root, 'child-harness', { handler, host: COORDINATOR_HOST, machineId: machineId(COORDINATOR_HOST) });
      const agyOnSecondRemote = await verifyBody(root, 'agy', { handler, host: remoteOrder[1], machineId: machineId(remoteOrder[1]) });
      assert.equal(check([...without('child-harness').filter((id) => {
        const r = report.rows.find((row) => row.runId === id);
        return r?.body !== 'agy';
      }), localChild.runId, agyOnSecondRemote.runId]).ok, false);

      // 4e. Subagent skipping focused test execution fails.
      const unverified = createBodyHandler({
        installed: () => true,
        doors: { subagent: graphSubagentDoor(async () => ({ output: 'PASS' }), GrokProvider, {}, () => 0) },
      });
      const skipped = await verifyBody(root, 'subagent', { handler: unverified, host: COORDINATOR_HOST });
      assert.equal(skipped.status, 'failed');
      assert.equal(check([skipped.runId]).rows.length, 0);

      ctx.recorder.event('hetero.m2.6body', {
        bodies: report.rows.map((r) => r.body).sort(),
        hosts: [...report.hosts].sort(),
        remoteChild: report.remoteChild,
        ok: report.ok,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 6,
        completed: report.rows.length,
        hints: 0,
        calls: calls.length,
      });
      return { ok: true };
    },
  },
];
