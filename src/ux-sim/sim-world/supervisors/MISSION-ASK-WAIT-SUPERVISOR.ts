import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { loadFleetConductorPolicy, nodeHarvest, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-ASK-WAIT-SUPERVISOR',
  title: 'Supervisor answers or times out a real mission ask; timeout notice reaches harvest',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'mission-ask-wait-'));
    try {
      const store = createMissionOutStore(root);
      const mission = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'output'), targetOutputPath: join(root, 'result') });
      const cliReply = async (...args: string[]) => {
        let output = '', errors = '';
        const cli = new Command();
        registerMissionOutCommand(cli, { stateRoot: () => root, write: text => { output += text; }, error: text => { errors += text; }, emit: () => {} });
        await cli.parseAsync(['mission', 'reply', '--mission', mission.missionId, '--json', ...args], { from: 'user' });
        if (errors) throw new Error(`mission reply: ${errors}`);
        return JSON.parse(output);
      };
      let answer: any, fallback: any, settled = false;
      const worker = runMissionOutWorker(root, mission.missionId, async running => {
        answer = await cliReply('--kind', 'ask', '--defaults', 'main', '--deadline', '2099-01-01T00:00:00.000Z', 'Which branch?');
        settled = true;
        fallback = await cliReply('--kind', 'ask', '--defaults', 'safe', '--deadline', '1970-01-01T00:00:00.000Z', 'Fallback?');
        await cliReply('--done', `${'work '.repeat(100)}final evidence`);
        writeFileSync(running.outputPath, 'final evidence');
        return { code: 0 };
      });
      let ask = store.replies(mission.missionId).find(event => event.kind === 'ask');
      for (let i = 0; !ask && i < 200; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        ask = store.replies(mission.missionId).find(event => event.kind === 'ask');
      }
      if (!ask || settled || store.read(mission.missionId)?.status !== 'running') throw new Error('running mission did not wait for ask');
      await cliReply('--kind', 'answer', '--reply-to', String(ask.sequence), 'feature');
      const delivered = store.replies(mission.missionId).find(event => event.kind === 'answer');
      if (delivered?.replyTo !== ask.sequence) throw new Error('mission reply transport did not preserve --reply-to');
      await worker;
      if (answer.answer !== 'feature' || answer.usedDefault) throw new Error('answer not delivered');
      if (fallback.answer !== 'safe' || !fallback.usedDefault) throw new Error('timeout not resolved');
      const completed = store.read(mission.missionId);
      const notice = '질문 미응답 · 기본값 safe 로 진행';
      if (!completed?.result?.startsWith(`${notice}\n`)) throw new Error('report lost timeout first line');
      const policy = loadMissionHarvestPolicy();
      const registration = registerSupervisorMission(root, policy, { missionId: mission.missionId, host: 'worker-a', cell: 'SIM-ASK-WAIT', version: '9.9.18', priority: 'P1', title: 'ask wait', branch: 'OP/sim-ask-wait', checkout: '~/wt/sim-ask-wait', base: policy.base, seat: 'OP', claim: true }, new Date('2026-12-16T00:00:00Z'));
      if (!registration.ok) throw new Error('registration failed');
      let body = '';
      const head = 'abcdef1234567890abcdef1234567890abcdef12';
      const ports = { hosts: () => ['worker-a'], readMission: () => ({ status: 'done', summary: completed.result }), missionPushCheck: () => ({ ok: true }), missionBranch: () => ({ ahead: 1, head }), mainSubjects: () => [], missionInMain: () => ({ landed: false, missing: 1 }), shipToHq: (input: { body: string }) => { body = input.body; return { ok: true, pr: 46915, head, created: true }; } } as unknown as ConductorPorts;
      nodeHarvest({ dir: root, ports, missionHarvest: policy, policy: loadFleetConductorPolicy(), now: new Date('2026-12-16T01:00:00Z'), runId: 'ask-wait' }); await nodeShipRound({ dir: root, ports, missionHarvest: policy, policy: loadFleetConductorPolicy(), now: new Date('2026-12-16T01:00:00Z'), runId: 'ask-wait' });
      if (!body.startsWith(`${notice}\n`) || !body.includes('final evidence')) throw new Error('harvest PR lost report');
      ctx.recorder.event('mission.ask-wait', { waited: true, answer: answer.answer, timeout: fallback.answer, firstLine: (completed.result ?? '').split('\n')[0], harvested: true });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'mission ask/wait invariant failed', diff: `expected all mission and harvest invariants to hold; observed ${String(e)}` }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
