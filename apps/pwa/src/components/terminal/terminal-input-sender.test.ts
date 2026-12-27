import { describe, expect, test } from 'bun:test';
import { createTerminalInputSender } from './terminal-input-sender';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('createTerminalInputSender', () => {
  test('queues before ready, then sends every chunk at once, in order, with the post-ready session', async () => {
    const ready = deferred<string>();
    const firstSend = deferred<unknown>();
    let sessionId = 'old-session';
    const sends: Array<{ method: string; sessionId: string; terminalId: string; data: string; peerId: string }> = [];
    const sender = createTerminalInputSender({
      send: (method, params) => {
        sends.push({ method, ...params });
        return sends.length === 1 ? firstSend.promise : Promise.resolve({});
      },
      ready: ready.promise,
      getSessionId: () => sessionId,
      terminalId: 'term-1',
      getPeerId: () => 'peer-1',
      log: () => {},
    });

    sender.push('ab');
    sender.push('c');
    expect(sends).toHaveLength(0);
    ready.resolve('new-session');
    await flush();
    expect(sessionId).toBe('old-session');
    // The answer to the first chunk has not come yet.
    expect(sends).toEqual(['ab', 'c'].map((data) => ({ method: 'terminal/input', sessionId: 'new-session', terminalId: 'term-1', data, peerId: 'peer-1' })));
    sessionId = 'subsequent-session';
    sender.push('d');
    firstSend.resolve({});
    await flush();
    expect(sends.map(({ data }) => data)).toEqual(['ab', 'c', 'd']);
    expect(sends.map(({ sessionId: sid }) => sid)).toEqual(['new-session', 'new-session', 'new-session']);
    sender.dispose();
  });

  test('keys typed while the line is away go to the next connection; without a holder they are reported', async () => {
    const make = (ready: Promise<string>, hold?: (data: string) => boolean) => {
      const sent: string[] = [], lost: number[] = [];
      return { sent, lost, sender: createTerminalInputSender({ send: async (_method, params) => { sent.push(params.data); }, ready, getSessionId: () => 'session', terminalId: 'term-1',
        getPeerId: () => 'peer-1', log: (_event, { dropped }) => { lost.push(dropped); }, hold }) };
    };
    let held = '';
    const away = make(Promise.resolve(''), (data) => { held += data; return true; });
    away.sender.push('l'); await flush(); away.sender.push('s'); away.sender.push('\r');
    expect(held).toBe('ls\r'); expect(away.lost).toEqual([]);
    const back = make(Promise.resolve('session')); back.sender.push(held); await flush();
    expect(back.sent).toEqual(['ls\r']);
    // The connection ends before it was ever ready: what waited goes along too.
    const ending = make(new Promise(() => {}), (data) => { held = data; return true; });
    ending.sender.push('pw'); ending.sender.push('d'); ending.sender.handOver('connection-closed'); ending.sender.dispose();
    expect(held).toBe('pwd'); expect(ending.lost).toEqual([]);
    const alone = make(Promise.resolve('')); await flush(); alone.sender.push('ls');
    expect(alone.lost).toEqual([2]);
  });

  test('sends a push immediately after ready', async () => {
    const sent: string[] = [];
    const sender = createTerminalInputSender({
      send: async (_method, params) => { sent.push(params.data); },
      ready: Promise.resolve('session'),
      getSessionId: () => 'session',
      terminalId: 'term-1',
      getPeerId: () => 'peer-1',
      log: () => {},
    });
    await flush();
    sender.push('x');
    expect(sent).toEqual(['x']);
    sender.dispose();
  });

  test('uses a confirmed session change after ready for later input', async () => {
    let sessionId = 'old-session';
    const sends: Array<{ data: string; sessionId: string }> = [];
    const sender = createTerminalInputSender({
      send: async (_method, params) => { sends.push({ data: params.data, sessionId: params.sessionId }); },
      ready: Promise.resolve('ready-session'),
      getSessionId: () => sessionId,
      terminalId: 'term-1',
      getPeerId: () => 'peer-1',
      log: () => {},
    });
    await flush();
    sender.push('before-change');
    await flush();
    sessionId = 'after-change';
    sender.confirmSession(sessionId);
    sender.push('after-change');
    await flush();
    expect(sends).toEqual([
      { data: 'before-change', sessionId: 'ready-session' },
      { data: 'after-change', sessionId: 'after-change' },
    ]);
    sender.dispose();
  });

  test('uses the ready ID before confirmation and the latest confirmed ID even when it equals the initial ID', async () => {
    let sessionId = 'A';
    const sends: Array<{ data: string; sessionId: string }> = [];
    const sender = createTerminalInputSender({
      send: async (_method, params) => { sends.push({ data: params.data, sessionId: params.sessionId }); },
      ready: Promise.resolve('B'),
      getSessionId: () => sessionId,
      terminalId: 'term-1',
      getPeerId: () => 'peer-1',
      log: () => {},
    });
    sender.confirmSession('A');
    sender.push('before-ready');
    await flush();
    sender.push('after-ready-before-confirmation');
    await flush();
    sessionId = 'A';
    sender.confirmSession('A');
    sender.push('after-confirmation');
    await flush();
    expect(sends).toEqual([
      { data: 'before-ready', sessionId: 'B' },
      { data: 'after-ready-before-confirmation', sessionId: 'B' },
      { data: 'after-confirmation', sessionId: 'A' },
    ]);
    sender.dispose();
  });

  test('reports all keys lost with a broken connection once, and never sends them again', async () => {
    const failure = deferred<unknown>();
    const logs: Array<{ event: string; reason: string; dropped: number }> = [];
    const sent: string[] = [];
    const sender = createTerminalInputSender({
      send: (_method, params) => { sent.push(params.data); return failure.promise; },
      ready: Promise.resolve('session'),
      getSessionId: () => 'session',
      terminalId: 'term-1',
      getPeerId: () => 'peer-1',
      log: (event, details) => logs.push({ event, ...details }),
    });
    sender.push('ab');
    sender.push('한');
    await flush();
    failure.reject(new Error('offline'));
    await flush(); await flush(); // the report waits one turn for the other lost keys
    expect(logs).toEqual([{ event: 'webterm.input.send-error', reason: 'Error: offline', dropped: 5 }]);
    sender.push('later');
    await flush();
    expect(sent).toEqual(['ab', '한', 'later']);
    sender.dispose();
  });

  test('reports only failed bytes when a middle pipelined send fails, without retrying', async () => {
    const responses = [deferred<unknown>(), deferred<unknown>(), deferred<unknown>()];
    const sent: string[] = [];
    const logs: Array<{ event: string; reason: string; dropped: number }> = [];
    const sender = createTerminalInputSender({
      send: (_method, params) => { sent.push(params.data); return responses[sent.length - 1].promise; },
      ready: Promise.resolve('session'),
      getSessionId: () => 'session',
      terminalId: 'term-1',
      getPeerId: () => 'peer-1',
      log: (event, details) => logs.push({ event, ...details }),
    });
    await flush();
    sender.push('a');
    sender.push('한');
    sender.push('c');
    expect(sent).toEqual(['a', '한', 'c']);
    responses[1].reject(new Error('offline'));
    responses[2].resolve({});
    responses[0].resolve({});
    await flush(); await flush(); // reporting is deferred to collect lost keys
    expect(logs).toEqual([{ event: 'webterm.input.send-error', reason: 'Error: offline', dropped: 3 }]);
    expect(sent).toEqual(['a', '한', 'c']);
    sender.dispose();
  });

  test('a lost key is reported while another is still on its way, also when the page reconnects at that moment', async () => {
    const lost = deferred<unknown>(); const reports: number[] = [];
    const open = () => createTerminalInputSender({
      send: (_method, params) => (params.data === 'lost' ? lost.promise : new Promise(() => {})), ready: Promise.resolve('session'), getSessionId: () => 'session',
      terminalId: 'term-1', getPeerId: () => 'peer-1', log: (_event, { dropped }) => { reports.push(dropped); },
    });
    const stays = open(); const leaves = open(); await flush();
    for (const sender of [stays, leaves]) { sender.push('lost'); sender.push('on its way'); }
    lost.reject(new Error('refused')); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    leaves.dispose(); expect(reports).toEqual([4]);
    await flush(); expect(reports).toEqual([4, 4]); stays.dispose();
  });

  test('discards queued data on dispose before ready', async () => {
    const ready = deferred<string>();
    const sent: string[] = [];
    const sender = createTerminalInputSender({
      send: async (_method, params) => { sent.push(params.data); },
      ready: ready.promise,
      getSessionId: () => 'session',
      terminalId: 'term-1',
      getPeerId: () => 'peer-1',
      log: () => {},
    });
    sender.push('discard');
    sender.dispose();
    ready.resolve('session');
    await flush();
    expect(sent).toEqual([]);
  });
});

describe('shellReady 관문 — 셸이 뜨기 전 입력은 모아 뒀다가 순서대로', () => {
  test('관문이 열리기 전엔 한 바이트도 안 보내고, 열리면 친 순서대로 보낸다', async () => {
    const sent: string[] = [];
    let open!: () => void;
    const shellReady = new Promise<void>((r) => { open = r; });
    const sender = createTerminalInputSender({
      send: async (_m, p) => { sent.push(p.data); return {}; },
      ready: Promise.resolve('sess-1'),
      getSessionId: () => 'sess-1',
      terminalId: 't1',
      getPeerId: () => 'peer',
      log: () => {},
      shellReady,
    });
    sender.push('cd /tmp');
    sender.push('\r');
    sender.push('\x1b[A');
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]);
    open();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual(['cd /tmp', '\r', '\x1b[A']);
  });
});
