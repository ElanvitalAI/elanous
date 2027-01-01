import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import type { spawn } from 'node:child_process';
import { Command } from 'commander';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider } from '../../../llm.js';
import { createMissionOutStore, createProcessAgentRunner, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { liveDeps, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { shellQuote } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cases = ['PROOF', 'OLD-BUILD', 'NO-TOOLS', 'LOST-PAD'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(edge => ({
  id: `GOAL-SUBAGENT-PAD-LAUNCH-ENABLE-${edge}`,
  title: `Subagent pad launch: ${edge}`,
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, edge);
      mkdirSync(root, { recursive: true });
      const lines: string[] = [];
      const cli = new Command().exitOverride();
      let id = '';
      registerMissionOutCommand(cli, { stateRoot: () => root, write: s => lines.push(s),
        error: s => { throw new Error(s); }, emit: () => {},
        startWorker: (_root, missionId) => { id = missionId; return process.pid; },
      });
      // Fake pad exposes the REAL installed CLI help. No copied capability fixture
      // on the happy path: removing the CLI advertisement makes this scene RED.
      const help = cli.commands.find(c => c.name() === 'mission')!.commands.find(c => c.name() === 'run')!.helpInformation();
      const hop = join(root, 'fake-hop'), helpFile = join(root, 'help.txt'), log = join(root, 'hop.log');
      writeFileSync(helpFile, edge === 'OLD-BUILD' ? '--agent codex, claude' : help);
      writeFileSync(hop, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(log)}\ncat >> ${shellQuote(log)}\n`   // the start script comes on stdin
        + (edge === 'LOST-PAD' ? 'exit 1\n' : 'cat ' + shellQuote(helpFile) + '\n'));
      chmodSync(hop, 0o755);
      const base = loadFleetConductorPolicy();
      const policy = { ...base, placement: { ...base.placement, sshArgv: [hop], scpArgv: [hop], remoteWork: join(root, 'work') } };
      const { ports } = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never,
        { policy, hostHoldReason: () => null });
      const launch = ports.launchMission!('sim-pad', 'sim-batch', 'Read the pad fixture.', { agent: 'subagent' }, null);
      if (edge === 'OLD-BUILD' || edge === 'LOST-PAD') {
        assert.equal(launch.ok, false);
        assert.ok(!launch.ok && launch.notStarted);
        assert.match(!launch.ok ? launch.detail : '', /Pad build lacks subagent-tools@1/);
        assert.equal(id, '');
        ctx.recorder.event('pad.refused', launch);
        return { ok: true };
      }
      assert.equal(launch.ok, true);
      assert.match(readFileSync(log, 'utf8'), /mission run --agent/);
      const proof = { kind: 'sim' as const, ref: 'supervisors/GOAL-SUBAGENT-PAD-LAUNCH-ENABLE-PROOF', status: 'exists' as const };
      const prompt = 'Read the pad fixture.\n' + contractDocumentBlock({ contract: 'goal-contract@1',
        core: [{ id: 'C1', claim: 'Read a fixture with subagent tools', security4: 'none', proof }],
        sim: { device: 'supervisors', status: 'exists' },
        edges: [{ id: 'E1', case: 'Missing tools', expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: 'Synthetic pad and provider', proof }],
      });
      writeFileSync(join(root, 'fixture.txt'), 'pad-fixture-sentinel');
      const parentCwd = process.cwd();
      try {
        process.chdir(root);
        await cli.parseAsync(['mission', 'run', '--agent', 'subagent', '--prompt', prompt,
          '--out', join(root, 'answer.md'), '--json'], { from: 'user' });
      } finally { process.chdir(parentCwd); }
      assert.ok(id, JSON.stringify(lines));
      assert.equal(JSON.parse(lines.at(-1)!).body, 'subagent');
      let calls = 0;
      const provider: LLMProvider = {
        name: 'sim', defaultModel: 'sim', available: () => true,
        async *chat() {},
        async *streamChat(messages) {
          if (!calls++) yield { type: 'tool_call', id: 'read', name: 'Read', args: { file_path: 'fixture.txt' } };
          else {
            assert.match(JSON.stringify(messages), /pad-fixture-sentinel/);
            yield { type: 'text', delta: 'Pad fixture read.' };
          }
        },
      };
      const noCli = (() => { throw new Error('A subagent must not launch an external agent CLI'); }) as typeof spawn;
      await runMissionOutWorker(root, id, createProcessAgentRunner(root, noCli, undefined, undefined, {
        provider, registry: new AgentRegistry(),
        ...(edge === 'NO-TOOLS' ? { hostTools: [] } : {}),
      }));
      const store = createMissionOutStore(root);
      const record = store.read(id)!;
      if (edge === 'NO-TOOLS') {
        assert.equal(record.status, 'failed');
        assert.match(record.error ?? '', /no-tools/);
        assert.equal(calls, 0);
        assert.equal(store.replies(id).filter(r => r.done).length, 0);
      } else {
        assert.equal(record.status, 'completed');
        assert.equal(calls, 2);
        assert.equal(readFileSync(join(root, 'answer.md'), 'utf8'), 'Pad fixture read.');
        assert.ok(record.tried?.some(t => t.body === 'subagent' && t.class === 'completed'));
        const receipt = JSON.parse(readFileSync(join(root, 'agent-missions', `${id}.subagent.jsonl`), 'utf8').trim().split('\n').at(-1)!);
        assert.equal(receipt.body, 'subagent');
        assert.equal(receipt.tools, 1);
        assert.equal(receipt.cwd, root);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'Subagent pad launch contract'); }
  },
}));
