import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAcpHandTurn } from '../acp/acp-hand-runner.js';
import { runAgyAcpMission, handEventsPath } from './agy-acp-mission.js';
import type { MissionOutRecord } from './mission-out.js';

describe('agy ACP retry boundary', () => {
  test('the one turn of a mission may last as long as the mission', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-wall-')), out = join(root, 'out');
    // A turn that says something every five minutes for `min` minutes, on a clock the test moves.
    const work = async (min: number) => {
      const record: MissionOutRecord = { missionId: `m${min}`, agent: 'agy', prompt: 'x', cwd: root, outputPath: out, targetOutputPath: out, status: 'running', createdAt: '', updatedAt: '' };
      let now = 0, id = 0, wall = 0;
      const due = new Map<number, { at: number; fn: () => void }>();
      const clock = { now: () => now, setTimeout: (fn: () => void, ms: number) => { due.set(++id, { at: now + ms, fn }); return id as never; }, clearTimeout: (t: unknown) => { due.delete(t as number); } };
      const r = await runAgyAcpMission(root, record, 'x', { runTurn: opts => runAcpHandTurn({ ...opts, clock, createAgent: () => ({
        start: async () => {}, newSession: async () => 's', selectSessionModel: async () => null,
        prompt: async (_s, _p, update) => {
          for (let m = 5; m <= min && !wall; m += 5) {
            now = m * 60_000;
            for (const [k, t] of [...due]) if (t.at <= now) { due.delete(k); t.fn(); }
            await Promise.resolve();
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
          }
          return { stopReason: 'end_turn' as const };
        },
        cancel: async () => { wall = now / 60_000; }, stop: async () => {},
      }) }) });
      return { ok: r.failureClass === undefined, wall };
    };
    try {
      expect(await work(200)).toEqual({ ok: true, wall: 0 });
      expect(await work(300)).toEqual({ ok: false, wall: 240 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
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
