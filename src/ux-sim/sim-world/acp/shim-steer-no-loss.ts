import type { AnyMessage, Stream } from '@agentclientprotocol/sdk';
import { openAcpLink } from '../../../acp/acp-client-link.js';
import type { SimWorldScenario } from '../types.js';

type Rec = Record<string, unknown>;
const text = (value: string) => ({ type: 'text' as const, text: value });
const cases = ['queued-error', 'urgent-error', 'empty-error', 'queued-success', 'carried-error'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: `ACP-V1-SHIM-STEER-NO-LOSS-${scene}`,
  title: `V1 shim steering delivery: ${scene}`,
  async run({ recorder }) {
    const toPeer = new TransformStream<AnyMessage, AnyMessage>();
    const toClient = new TransformStream<AnyMessage, AnyMessage>();
    const writer = toClient.writable.getWriter();
    const reader = toPeer.readable.getReader();
    const send = (frame: Rec) => writer.write(frame as AnyMessage);
    const reply = (id: unknown) => send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    const fail = (id: unknown) => send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Synthetic peer failure' } });
    let firstId: unknown;
    let started!: () => void;
    const firstStarted = new Promise<void>(resolve => { started = resolve; });
    const prompts: unknown[] = [];
    const peer = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        const frame = value as Rec;
        if (frame.method === 'initialize') await send({ jsonrpc: '2.0', id: frame.id, result: {
          protocolVersion: 1, agentCapabilities: {}, authMethods: [],
        } });
        if (frame.method === 'session/prompt') {
          prompts.push((frame.params as Rec).prompt);
          if (firstId === undefined) { firstId = frame.id; started(); }
          else if (scene === 'carried-error') await fail(frame.id);
          else await reply(frame.id);
        }
        // v1 cancel is a notification: the peer answers the pending prompt with an error.
        if (frame.method === 'session/cancel') await fail(firstId);
      }
    })();
    const stream: Stream = { writable: toPeer.writable, readable: toClient.readable };
    const link = await openAcpLink(stream, {
      versions: [1], clientInfo: { name: 'shim-sim', version: '0.0.0' },
      clientCapabilities: {}, shim: {}, backendId: 'synthetic-peer',
      host: { sessionUpdate() {}, extNotification() {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) },
    });
    const sessionId = 'synthetic-session';
    try {
      recorder.step('inject-peer-boundary');
      const turn = link.prompt({ sessionId, prompt: [text('initial')] }).catch(error => error);
      await firstStarted;
      const queued = scene !== 'empty-error';
      const urgent = scene === 'urgent-error';
      const ack = queued ? await link.request('_session/steering', {
        sessionId, prompt: [text('steer')],
        ...(urgent ? { _meta: { steering: { urgency: 'urgent' } } } : {}),
      }) : null;
      if (!urgent) {
        if (scene === 'queued-success') await reply(firstId);
        else await fail(firstId);
      }
      const result = await turn;
      const firstFailed = result instanceof Error;
      let nextFailure: unknown;
      if (scene === 'queued-error' || scene === 'empty-error' || scene === 'carried-error') {
        nextFailure = await link.prompt({ sessionId, prompt: [text('next')] }).catch(error => error);
      }
      const failure = scene === 'carried-error' ? nextFailure : result;
      const rows = (failure as { data?: { failedSteering?: unknown } })?.data?.failedSteering;
      const expected = scene === 'urgent-error'
        ? [[text('initial')]]
        : scene === 'queued-success'
          ? [[text('initial')], [text('steer')]]
          : [[text('initial')], ...(scene === 'empty-error' ? [[text('next')]] : [[text('steer'), text('next')]])];
      const failedRow = JSON.stringify(rows) === JSON.stringify([
        { outcome: 'failed', reason: 'Synthetic peer failure', prompt: [text('steer')] },
      ]);
      const pass = JSON.stringify(prompts) === JSON.stringify(expected)
        && firstFailed === (scene !== 'queued-success')
        && (!queued || ack?.outcome === 'injected')
        && (!(urgent || scene === 'carried-error') || failedRow)
        && (scene !== 'empty-error' || rows === undefined);
      recorder.event('done-when', { synthetic: true, pass, scene, prompts, firstFailed, failedRow });
      return pass ? { ok: true } : { ok: false, diff: JSON.stringify({ prompts, firstFailed, rows }) };
    } finally {
      link.close();
      await reader.cancel();
      await peer;
      await writer.close().catch(() => {});
    }
  },
}));
