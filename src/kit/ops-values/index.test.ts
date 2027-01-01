import { expect, test } from 'bun:test';
import { parseOpsRegistry, requireOpsReach, requireReachCheck } from './index.js';
import { readOpsRegistry } from './registry.js';
import { checkOpsValueReach } from './reach-check.js';

const registry = (keys: Record<string, unknown>) => parseOpsRegistry({ version: 1, writers: ['OP'], keys });

test('reach reporting keeps main baseline enforcement and the real split registry', () => {
  const legacy = registry({ 'old.yaml#limit': { type: 'int' } });
  expect(() => checkOpsValueReach(legacy, ['old.yaml#limit'], [], [])).toThrow('old.yaml#limit');
  const actual = readOpsRegistry('graphs/policies/ops-values.yaml');
  const destinations = requireOpsReach(actual);
  expect(destinations).toContainEqual({ key: 'warm-pool-keeper.yaml#stale_hours', reach: 'headquarters' });
  expect(destinations.some(row => row.key === 'warm-pool-keeper.yaml#lend.warm')).toBe(false);
});

test('complete reach check reports destinations and rejects missing and invalid classifications', () => {
  const complete = registry({
    'a.yaml#local': { type: 'int', reach: 'headquarters' },
    'b.yaml#sent': { type: 'bool', reach: 'launch' },
    'c.yaml#body': { type: 'string', reach: 'body' },
  });
  expect(requireOpsReach(complete)).toEqual([
    { key: 'a.yaml#local', reach: 'headquarters' },
    { key: 'b.yaml#sent', reach: 'launch' },
    { key: 'c.yaml#body', reach: 'body' },
  ]);
  expect(() => requireOpsReach(registry({ 'a.yaml#missing': { type: 'int' } }))).toThrow('a.yaml#missing');
  expect(() => registry({ 'a.yaml#invalid': { type: 'int', reach: 'unknown' } })).toThrow('a.yaml#invalid');
  expect(() => requireOpsReach({ ...complete, keys: [{ ...complete.keys[0]!, reach: 'unknown' as never }] })).toThrow('a.yaml#local');
});

test('existing launch and headquarters boundaries remain enforced', () => {
  const complete = registry({ 'a.yaml#local': { type: 'int', reach: 'headquarters' }, 'b.yaml#sent': { type: 'bool', reach: 'launch' } });
  expect(() => requireReachCheck(complete, complete, ['b.yaml#sent'], ['b.yaml#sent'])).not.toThrow();
  expect(() => requireReachCheck(complete, complete, [], [])).toThrow('b.yaml#sent');
  expect(() => requireReachCheck(complete, complete, ['b.yaml#sent'], ['a.yaml#local'])).toThrow('a.yaml#local');
  expect(() => requireReachCheck(complete, complete, ['b.yaml#sent'], ['unknown.yaml#value'])).toThrow('unknown.yaml#value');
});

test('invalid synthetic reach inputs fail with their offending value names', () => {
  const complete = registry({
    'hq.yaml#secret': { type: 'int', reach: 'headquarters' },
    'bundled.yaml#sent': { type: 'int', reach: 'launch' },
    'body.yaml#local': { type: 'int', reach: 'body' },
  });
  expect(() => requireReachCheck(complete, complete, ['bundled.yaml#sent'], ['bundled.yaml#sent', 'body.yaml#local'])).not.toThrow();
  expect(() => requireReachCheck(complete, complete, ['bundled.yaml#sent'], ['synthetic.yaml#unregistered'])).toThrow('ops-values.yaml: unregistered values read by remote body: synthetic.yaml#unregistered');
  expect(() => requireReachCheck(complete, complete, [], [])).toThrow('ops-values.yaml: launch values not carried: bundled.yaml#sent');
  expect(() => requireReachCheck(complete, complete, ['bundled.yaml#sent'], ['hq.yaml#secret'])).toThrow('ops-values.yaml: headquarters-only values read by remote body: hq.yaml#secret');
  expect(() => checkOpsValueReach(complete, ['hq.yaml#secret', 'bundled.yaml#sent', 'body.yaml#local'], ['bundled.yaml#sent'], ['synthetic.yaml#unregistered'])).toThrow('synthetic.yaml#unregistered');
  expect(() => checkOpsValueReach(complete, ['hq.yaml#secret', 'bundled.yaml#sent', 'body.yaml#local'], [], [])).toThrow('bundled.yaml#sent');
  expect(() => checkOpsValueReach(complete, ['hq.yaml#secret', 'bundled.yaml#sent', 'body.yaml#local'], ['bundled.yaml#sent'], ['hq.yaml#secret'])).toThrow('hq.yaml#secret');
});
