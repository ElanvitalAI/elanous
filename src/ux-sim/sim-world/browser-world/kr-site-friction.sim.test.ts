import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { krSiteBridge, page } from './kr-site-friction.js';

const parent = mkdtempSync(join(tmpdir(), 'kr-site-friction-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

test.each(['GOAL-BROWSER-LOCALE-KR-SITES-PROOF', 'BROWSER-LOCALE-KR-SITES-EMPTY', 'BROWSER-LOCALE-KR-SITES-UNSAFE-URL'])('registered scene %s uses the real world verb', async id => {
  const result = await runSimKit({
    ref: `supervisors/${id}`, seeds: [1], isolate: 'inline', parent, publish: () => null, sourceHead: null,
    isolationDeps: { lockParent: parent, portFree: async () => true },
  });
  expect(result.receipt.verdict, JSON.stringify(result)).toBe('green');
  expect(result.receipt.scenes).toEqual([id]);
}, 30_000);

test.each(['approve', 'decline'] as const)('manual card %s never executes an automated browser action', async answer => {
  const bridge = krSiteBridge(mkdtempSync(join(parent, 'answer-')));
  expect((await bridge.verbs()).find(v => v.id === 'kr-site-handoff')).toMatchObject({ available: true, needsPage: false });
  const out = await bridge.run({ verb: 'kr-site-handoff', ctx: { ...page, input: 'secure-keypad' } });
  expect(out.status).toBe('waiting');
  if (out.status !== 'waiting') throw Error('Missing card');
  const answered = await bridge.decide(out.card.id, answer, 'cli');
  expect(answered.status).toBe(answer === 'approve' ? 'ok' : 'refused');
  expect(bridge.ledger.cards()[0]?.status).toBe(answer === 'approve' ? 'approved' : 'declined');
});

test.each(['unknown private input', 'certificate secure-keypad'])('unknown or ambiguous report is not retained: %s', async input => {
  const bridge = krSiteBridge(mkdtempSync(join(parent, 'unknown-')));
  const out = await bridge.run({ verb: 'kr-site-handoff', ctx: { ...page, input } });
  expect(out.status).toBe('refused');
  expect(bridge.ledger.cards()).toHaveLength(0);
  expect(JSON.stringify(bridge.ledger.list())).not.toContain(input);
});
