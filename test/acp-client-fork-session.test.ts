import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { SessionId } from '@agentclientprotocol/sdk';
import { AcpAgent } from '../src/acp/client.js';
import { AcpForkSessionUnsupportedError } from '../src/acp/capabilities.js';
import { debug } from '../src/debug/log.js';

type ForkConnection = {
  forkSession: (request: {
    sessionId: SessionId;
    cwd: string;
    mcpServers: unknown[];
  }) => Promise<unknown>;
};

function setConnection(agent: AcpAgent, connection: ForkConnection): void {
  (agent as unknown as { connection: ForkConnection }).connection = connection;
}

function recordCapabilities(agent: AcpAgent, fork: boolean): void {
  (agent as unknown as {
    recordCapabilities: (capabilities: unknown, protocolVersion: number) => void;
  }).recordCapabilities({
    sessionCapabilities: fork ? { fork: {} } : {},
  }, 1);
}

describe('AcpAgent.forkSession', () => {
  afterEach(() => {
    spyOn(debug, 'log').mockRestore();
  });

  test('delegates the advertised capability through the link session/fork call and observes it separately from resume', async () => {
    const agent = new AcpAgent({ backendId: 'claude', cwd: '/workspace', log: () => {} });
    const response = { sessionId: 'fork-1' as SessionId };
    const connection = {
      forkSession: async () => response,
    };
    const linkForkSession = spyOn(connection, 'forkSession');
    const events: Array<{ category: string; event: string; data: unknown }> = [];
    const logSpy = spyOn(debug, 'log').mockImplementation((category, event, data) => {
      events.push({ category, event, data });
    });
    setConnection(agent, connection);
    recordCapabilities(agent, true);

    await expect(agent.forkSession({ sessionId: 'source-1' as SessionId })).resolves.toBe(response);

    expect(linkForkSession).toHaveBeenCalledTimes(1);
    expect(linkForkSession).toHaveBeenCalledWith({
      sessionId: 'source-1', cwd: '/workspace', mcpServers: [],
    });
    expect(events).toContainEqual({
      category: 'acp.client', event: 'session-fork', data: { sessionId: 'source-1' },
    });
    expect(events.some(({ event }) => event === 'session-resume')).toBe(false);
    logSpy.mockRestore();
  });

  test('rejects an unadvertised fork capability without calling the SDK', async () => {
    const agent = new AcpAgent({ backendId: 'claude', cwd: '/workspace' });
    const connection = {
      forkSession: async () => ({ sessionId: 'fork-1' as SessionId }),
    };
    const linkForkSession = spyOn(connection, 'forkSession');
    setConnection(agent, connection);
    recordCapabilities(agent, false);

    await expect(agent.forkSession({ sessionId: 'source-1' as SessionId }))
      .rejects.toBeInstanceOf(AcpForkSessionUnsupportedError);
    expect(linkForkSession).not.toHaveBeenCalled();
  });

  test('rejects before initialization with the resumeSession connection error', async () => {
    const agent = new AcpAgent({ backendId: 'claude', cwd: '/workspace' });

    await expect(agent.forkSession({ sessionId: 'source-1' as SessionId }))
      .rejects.toThrow('AcpAgent not started');
  });
});
