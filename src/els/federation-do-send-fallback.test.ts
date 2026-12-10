// OPERATOR-DO-SEND-FALLBACK (RUN-DOCTOR #340491 · DSP mail#340430): a loop caller with an unprovable pane token is
// refused for `els do` (raw typing) — and the refusal line names the standard path itself: «queue a line with
// `els send`». The federation `do` router now follows that line for LOCAL panes: the same line travels as
// `op: 'send'` (the queued standard path, already in LOCAL_OPERATOR_OPS — the server audits it). A remote owner's
// refusal is respected, never retried from here. Expectations are independent literals.
import { expect, test } from 'bun:test';
import type { ElsResult } from './core.js';
import { createFederation, type FederationDeps } from './federation.js';
import { operatorFallbackRefusal } from './local-operator.js';
import type { ElsRequest } from './protocol.js';

const REFUSAL = operatorFallbackRefusal('do')!;

function fedWith(calls: ElsRequest[], answers: { do?: ElsResult; send?: ElsResult }, extra: Partial<FederationDeps> = {}) {
  const deps: FederationDeps = {
    localHost: 'test-host',
    registry: { hosts: [], rejected: [] },
    fetchJson: async () => ({ status: 599, body: {} }),
    askLocal: async (request) => {
      calls.push(request);
      if (request.op === 'do') return answers.do ?? { exitCode: 0, message: 'els do: delivered' };
      if (request.op === 'send') return answers.send ?? { exitCode: 0, message: `els send: ${(request as { pane: string }).pane} 20 chars` };
      return { exitCode: 0, message: '' };
    },
    ...extra,
  };
  return createFederation(deps);
}

test('local do refused for an unprovable pane token → the same line is queued with send (the refusal’s own path)', async () => {
  const calls: ElsRequest[] = [];
  const fed = fedWith(calls, { do: { exitCode: 1, message: REFUSAL } });
  const answer = await fed.do('hq/HAND-04/paneX', 'continue your cell ELS-REMOTE-TAB-CLOUD-VM', 'UX');
  expect(answer.exitCode, answer.message).toBe(0);
  expect(calls.map((r) => r.op)).toEqual(['do', 'send']);
  expect(calls[0]).toMatchObject({ pane: 'paneX', text: 'continue your cell ELS-REMOTE-TAB-CLOUD-VM' });
  expect(calls[1]).toMatchObject({ op: 'send', pane: 'paneX', text: 'continue your cell ELS-REMOTE-TAB-CLOUD-VM', line: true });   // ELS-NO-ENTER-SENDS-ENTER: a whole line, said so
});

test('a bare pane ref (no address) takes the same fallback', async () => {
  const calls: ElsRequest[] = [];
  const fed = fedWith(calls, { do: { exitCode: 1, message: REFUSAL } });
  const answer = await fed.do('paneY', 'retarget: continue your cell', 'UX');
  expect(answer.exitCode, answer.message).toBe(0);
  expect(calls.map((r) => r.op)).toEqual(['do', 'send']);
  expect(calls[1]).toMatchObject({ op: 'send', pane: 'paneY' });
});

test('a send-side refusal surfaces unchanged — the fallback never masks why the queue said no', async () => {
  const calls: ElsRequest[] = [];
  const fed = fedWith(calls, {
    do: { exitCode: 1, message: REFUSAL },
    send: { exitCode: 1, message: 'els send: paneX is already running, not sent' },
  });
  const answer = await fed.do('hq/HAND-04/paneX', 'continue', 'UX');
  expect(answer.exitCode).toBe(1);
  expect(answer.message).toContain('already running, not sent');
  expect(calls.map((r) => r.op)).toEqual(['do', 'send']);
});

test('a local do failure that is not the operator-fallback refusal is returned as-is (one attempt)', async () => {
  const calls: ElsRequest[] = [];
  const fed = fedWith(calls, { do: { exitCode: 1, message: 'els do: unknown pane ghost' } });
  const answer = await fed.do('hq/x/ghost', 'line', 'UX');
  expect(answer.message).toBe('els do: unknown pane ghost');
  expect(calls.map((r) => r.op)).toEqual(['do']);
});

test('a remote owner’s refusal is respected — no send retry from here', async () => {
  const calls: ElsRequest[] = [];
  const fed = fedWith(calls, {}, {
    registry: { hosts: [{ name: 'msb1', baseUrl: 'http://msb1:8790' }], rejected: [] },
    postJson: async () => ({ status: 403, body: { error: 'remote do-allow list says no' } }),
  });
  const answer = await fed.do('msb1:ws1/t1/p1', 'line', 'UX');
  expect(answer.exitCode).toBe(1);
  expect(answer.message).toContain('msb1 refused');
  expect(calls).toEqual([]);
});
