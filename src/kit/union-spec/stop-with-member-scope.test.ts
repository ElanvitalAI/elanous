import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';

test('handoff forwards member scope while retaining completed words on stop', async () => {
  const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'scope-stop' }, spec: {
    goal: 'Do both parts', bodies: { a: { needs: { verbs: ['make'] } }, b: { needs: { verbs: ['verify'] } } },
    topology: { pattern: 'handoff', agents: [{ name: 'alice', body: 'a', scope: 'first' }, { name: 'bob', body: 'b', scope: 'second' }], first: 'alice', maxHandoffs: 3 }, failure: { retry: 0 }, // source: #64313
  } }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  const controller = new AbortController();
  const labels: unknown[] = [];
  const result = await runPattern(spec, { now: Date.now, signal: controller.signal, record() {}, async launch(_request, _signal, _lifecycle, member, part) {
    labels.push([member, part]);
    if (member === 'alice') return { ok: true, output: '{"done":"first words","open":"second","to":"bob","refusal":"outside scope"}' };
    controller.abort();
    return new Promise(() => {});
  } });
  expect(labels).toEqual([['alice', 'first'], ['bob', 'second']]);
  expect(result.endReason).toBe('cancelled');
  expect(result.soFar).toEqual([{ member: 'alice', text: '{"done":"first words","open":"second","to":"bob","refusal":"outside scope"}' }]);
});
