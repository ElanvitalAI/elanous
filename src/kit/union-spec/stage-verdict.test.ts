import { expect, test } from 'bun:test';
import { readStageVerdict } from './stage-verdict.js';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';
import { runUnionDocument } from './document.js';

test('only explicit boolean verdicts with findings are accepted', () => {
  expect(readStageVerdict('```json\n{"pass":false,"finding":"wrong hour"}\n```')).toEqual({ pass: false, finding: 'wrong hour' });
  expect(readStageVerdict('{"pass":true,"finding":""}')).toEqual({ pass: true, finding: '' });
  for (const text of ['wrong', '{"pass":"false","finding":"wrong"}', '{"pass":false,"finding":""}', '{"pass":true}', 'null']) expect(readStageVerdict(text)).toBeUndefined();
});

test('sequential verify stages require JSON verdict when retry > 0 and still honor explicit negative verdicts at retry 0', async () => {
  const doc = (retry: number) => JSON.stringify({
    apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'verdict-gate' },
    spec: {
      goal: 'check',
      bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
      topology: { pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }, { name: 'check', body: 'checker' }] },
      failure: { retry },
    },
  });
  const s0 = parseUnionSpec(doc(0));
  if (Array.isArray(s0)) throw new Error(JSON.stringify(s0));
  const plain0 = await runPattern(s0, { now: () => 0, record() {}, async launch() { return { ok: true, output: 'plain' }; } });
  expect(plain0.endReason).toBe('done');
  const neg0 = await runPattern(s0, { now: () => 0, record() {}, async launch({ needs }) { return { ok: true, output: needs.verbs[0] === 'verify' ? '{"pass":false,"finding":"bad"}' : 'ok' }; } });
  expect(neg0.endReason).toBe('failed');
  expect(neg0.detail?.open).toBe('bad');

  const s1 = parseUnionSpec(doc(1));
  if (Array.isArray(s1)) throw new Error(JSON.stringify(s1));
  const missing1 = await runPattern(s1, { now: () => 0, record() {}, async launch() { return { ok: true, output: 'plain' }; } });
  expect(missing1.endReason).toBe('failed');
  expect(missing1.detail?.status).toBe('not checked');
});

test('failed verification stays open when synthesis fails and preserves the maker result', async () => {
  const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'verdict-and-fallback' }, spec: {
    goal: 'Check the draft',
    bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
    topology: { pattern: 'sequential', stages: [{ name: 'draft', body: 'maker' }, { name: 'check', body: 'checker' }] },
    failure: { retry: 0 }, // source: #64292
  } });
  const result = await runUnionDocument(document, { now: Date.now, record() {}, async launch({ task, needs }) {
    if (task.taskId === 'one-answer-synthesis') return { ok: false, output: '' };
    return { ok: true, output: needs.verbs[0] === 'verify' ? '{"pass":false,"finding":"wrong time"}' : 'Draft at 14:00' };
  } });
  expect(result.record.endReason).toBe('failed');
  expect(result.record.detail?.open).toBe('wrong time');
  expect(result.final?.open).toContain('wrong time');
  expect(result.final?.answer).toContain('maker: Draft at 14:00');
});

test('a cancelled verifier retry returns without waiting for a member that ignores abort', async () => {
  const spec = parseUnionSpec(JSON.stringify({
    apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'cancel-verdict' },
    spec: {
      goal: 'check',
      bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
      topology: { pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }, { name: 'check', body: 'checker' }] },
      failure: { retry: 1 }, // source: #64292
    },
  }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  const controller = new AbortController();
  let verifierStarted = false;
  const result = await runPattern(spec, {
    now: () => 0, signal: controller.signal, record() {},
    async launch({ needs }) {
      if (needs.verbs[0] === 'verify') {
        verifierStarted = true;
        controller.abort();
        return new Promise(() => {});
      }
      return { ok: true, output: 'made' };
    },
  });
  expect(verifierStarted).toBe(true);
  expect(result.endReason).toBe('cancelled');
});
