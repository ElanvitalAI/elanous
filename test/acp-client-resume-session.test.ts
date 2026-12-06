import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { SessionConfigOption, SessionId } from '@agentclientprotocol/sdk';
import { AcpAgent } from '../src/acp/client.js';
import { AcpResumeSessionUnsupportedError } from '../src/acp/capabilities.js';
import { debug } from '../src/debug/log.js';

type ResumeConnection = {
  resumeSession: (request: {
    sessionId: SessionId;
    cwd: string;
    mcpServers: unknown[];
  }) => Promise<unknown>;
};

function setConnection(agent: AcpAgent, connection: ResumeConnection): void {
  (agent as unknown as { connection: ResumeConnection }).connection = connection;
}

function recordCapabilities(agent: AcpAgent, resume: boolean): void {
  (agent as unknown as {
    recordCapabilities: (capabilities: unknown, protocolVersion: number) => void;
  }).recordCapabilities({
    sessionCapabilities: resume ? { resume: {} } : {},
  }, 1);
}

describe('AcpAgent.resumeSession', () => {
  afterEach(() => {
    spyOn(debug, 'log').mockRestore();
  });

  test('delegates the advertised capability through the single unstable SDK call and observes it', async () => {
    const agent = new AcpAgent({ backendId: 'claude', cwd: '/workspace', log: () => {} });
    const response = { configOptions: null };
    const connection = {
      resumeSession: async () => response,
    };
    const unstableResumeSession = spyOn(connection, 'resumeSession');
    const events: Array<{ category: string; event: string; data: unknown }> = [];
    const logSpy = spyOn(debug, 'log').mockImplementation((category, event, data) => {
      events.push({ category, event, data });
    });
    setConnection(agent, connection);
    recordCapabilities(agent, true);

    await expect(agent.resumeSession({ sessionId: 'resume-1' as SessionId })).resolves.toBe(response);

    expect(unstableResumeSession).toHaveBeenCalledTimes(1);
    expect(unstableResumeSession).toHaveBeenCalledWith({
      sessionId: 'resume-1', cwd: '/workspace', mcpServers: [],
    });
    expect(events).toContainEqual({
      category: 'acp.client', event: 'session-resume', data: { sessionId: 'resume-1' },
    });
    logSpy.mockRestore();
  });

  test('rejects an unadvertised resume capability without calling the SDK', async () => {
    const agent = new AcpAgent({ backendId: 'claude', cwd: '/workspace' });
    const connection = {
      resumeSession: async () => ({ configOptions: null }),
    };
    const unstableResumeSession = spyOn(connection, 'resumeSession');
    setConnection(agent, connection);
    recordCapabilities(agent, false);

    await expect(agent.resumeSession({ sessionId: 'resume-1' as SessionId }))
      .rejects.toBeInstanceOf(AcpResumeSessionUnsupportedError);
    expect(unstableResumeSession).not.toHaveBeenCalled();
  });

  test('rejects before initialization with the loadSession connection error', async () => {
    const agent = new AcpAgent({ backendId: 'claude', cwd: '/workspace' });

    await expect(agent.resumeSession({ sessionId: 'resume-1' as SessionId }))
      .rejects.toThrow('AcpAgent not started');
  });
});

describe('AcpAgent load/resume configuration cache', () => {
  for (const method of ['loadSession', 'resumeSession'] as const) {
    test(`${method} replaces cached options and clears stale options on null or missing config`, async () => {
      const agent = new AcpAgent({ backendId: 'claude', cwd: '/workspace', log: () => {} });
      const options: SessionConfigOption[] = [{ id: 'model', name: 'Model', type: 'select', currentValue: 'new', options: [{ value: 'new', name: 'New' }] }];
      let response: { configOptions?: unknown } = { configOptions: options };
      const connection = { loadSession: async () => response, resumeSession: async () => response };
      (agent as unknown as { connection: unknown }).connection = connection;
      (agent as unknown as { recordCapabilities: (c: unknown, v: number) => void }).recordCapabilities({ loadSession: true, sessionCapabilities: { resume: {} } }, 1);
      const sid = 'session-config' as SessionId;
      const cache = (agent as unknown as { sessionConfigOptions: Map<SessionId, unknown> }).sessionConfigOptions;
      cache.set(sid, [{ id: 'stale' }]);
      await agent[method]({ sessionId: sid });
      expect(agent.getSessionConfigOptions(sid)).toEqual(options);
      response = { configOptions: null };
      await agent[method]({ sessionId: sid });
      expect(agent.getSessionConfigOptions(sid)).toEqual([]);
      expect(cache.has(sid)).toBe(false);
      cache.set(sid, options);
      response = {};
      await agent[method]({ sessionId: sid });
      expect(cache.has(sid)).toBe(false);
    });
  }
});
