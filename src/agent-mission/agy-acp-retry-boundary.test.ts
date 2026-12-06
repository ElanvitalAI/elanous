import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAcpHandTurn } from '../acp/acp-hand-runner.js';
import { runAgyAcpMission, handEventsPath } from './agy-acp-mission.js';
import type { MissionOutRecord } from './mission-out.js';

describe('agy ACP retry boundary', () => {
  for (const scenario of ['auth', 'thought', 'plan', 'permission', 'running', 'setup'] as const) {
    test(`${scenario} provider evidence`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'agy-boundary-'));
      const record: MissionOutRecord = { missionId: 'm', agent: 'agy', prompt: 'x', cwd: root, outputPath: join(root, 'out'), targetOutputPath: join(root, 'out'), status: 'running', createdAt: '', updatedAt: '' };
      try {
        const result = await runAgyAcpMission(root, record, 'x', { runTurn: (opts) => runAcpHandTurn({
          ...opts,
          createAgent: (agentOpts) => ({
            start: async () => {},
            newSession: async () => {
              if (scenario === 'setup') agentOpts.onFrame?.('incoming', { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'plan', entries: [] } } });
              return 's';
            },
            selectSessionModel: async () => null,
            prompt: async (_sid, _prompt, update) => {
              if (scenario === 'thought') update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } });
              if (scenario === 'plan') update({ sessionUpdate: 'plan', entries: [] });
              if (scenario === 'permission') await agentOpts.permissionApprover?.({ backendId: 'agy', sessionId: 's', title: 'read', kind: 'read', options: [] });
              if (scenario === 'running') agentOpts.onFrame?.('incoming', { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'running' } } });
              throw new Error('authentication required');
            },
            cancel: async () => {}, stop: async () => {},
          }),
        }) });
        expect(result.failureClass).toBe('auth');
        expect(result.turns).toBe(scenario === 'auth' || scenario === 'setup' ? 0 : 1);
        const events = readFileSync(handEventsPath(root, 'm'), 'utf8').trim().split('\n').map((row) => JSON.parse(row).kind);
        expect(events).toContain('turn.started');
        expect(events.includes('turn.provider_started')).toBe(result.turns === 1);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
});
