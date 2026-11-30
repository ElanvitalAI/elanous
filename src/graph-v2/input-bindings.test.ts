import { expect, test } from 'bun:test';
import { bindGraphV2NodeInput, bindGraphV2StoreWriteInput } from './input-bindings.js';
import { evaluateGraphV2MapWhere, parseWorkflowFilterWhere, validateGraphV2MapWhere } from './map-where.js';

test('Graph v2 capability input bindings resolve graph context, run input, and earlier node outputs', () => {
  expect(bindGraphV2NodeInput({
    memberId: '$context.memberId', suggestionId: '$input.suggestionId',
    title: '$lookup-suggestion.evidence.suggestion.ask', artifact: '$build.evidence.artifact', suggestion: { id: 'map-1' }, mapped: '$suggestion',
  }, { suggestionId: 's-1', context: { memberId: 'member-a' } }, {
    'lookup-suggestion': { evidence: { suggestion: { ask: 'Build this' } } },
    build: { evidence: { artifact: { id: 'artifact-1' } } },
  })).toEqual({ memberId: 'member-a', suggestionId: 's-1', title: 'Build this', artifact: { id: 'artifact-1' }, suggestion: { id: 'map-1' }, mapped: { id: 'map-1' } });
});

test('Graph v2 binds result paths for valid dotted and uppercase node IDs and indexed input', () => {
  const outputs = { 'A': { result: { value: 'wrong' } }, 'A.v_2': { result: { rows: [{ value: 7 }] } } };
  expect(bindGraphV2NodeInput({ value: '$A.v_2.result.rows.0.value', all: '$input', first: '$input.rows.0' },
    { rows: [42] }, outputs)).toEqual({ value: 7, all: { rows: [42] }, first: 42 });
  expect(bindGraphV2NodeInput('$input.0.value', [{ value: 9 }], outputs)).toBe(9);
  expect(() => bindGraphV2NodeInput('$A.v_2.result.rows.1', {}, outputs)).toThrow('unbound graph input reference');
  expect(() => bindGraphV2NodeInput('$A.v_2.result.__proto__', {}, outputs)).toThrow('unbound graph input reference');
});

test('hyphenated paths bind and missing paths fail closed', () => {
  const outputs = { source: { result: { 'row-id': 7 } } };
  expect(bindGraphV2NodeInput({ fromOutput: '$source.result.row-id', fromInput: '$input.row-id',
    optional: '$input.missing-key?' }, { 'row-id': 9 }, outputs)).toEqual({ fromOutput: 7, fromInput: 9 });
  expect(() => bindGraphV2NodeInput('$source.result.missing-key', {}, outputs)).toThrow('unbound graph input reference');
});

test('dotted output IDs use the longest result boundary and missing IDs fail closed', () => {
  const outputs = { a: { result: { b: { result: { value: 'short' } } } }, 'a.result.b': { result: { value: 'long' } } };
  expect(bindGraphV2NodeInput('$a.result.b.result.value', {}, outputs)).toBe('long');
  expect(() => bindGraphV2NodeInput('$missing.node.result.value', {}, outputs))
    .toThrow('unbound graph output reference');
});

test('reserved input and context references cannot be shadowed by node outputs', () => {
  const outputs = { input: { result: { value: 'shadow' } }, context: { result: { value: 'shadow' } } };
  expect(bindGraphV2NodeInput({ a: '$input.result.value', b: '$context.result.value' },
    { result: { value: 'input' }, context: { result: { value: 'context' } } }, outputs))
    .toEqual({ a: 'input', b: 'context' });
});

test('two-term map.where validates and evaluates single comparisons while rejecting expression engines', () => {
  const valid = validateGraphV2MapWhere({ left: '$item.role', op: '==', right: 'admin' }, 'item');
  expect(valid).toEqual({ left: '$item.role', op: '==', right: 'admin' });
  expect(evaluateGraphV2MapWhere(valid!, { alias: 'item', item: { role: 'admin' }, index: 0 })).toBe(true);
  expect(evaluateGraphV2MapWhere(valid!, { alias: 'item', item: { role: 'guest' }, index: 1 })).toBe(false);
  const indexWhere = validateGraphV2MapWhere({ left: '$index', op: '!=', right: 0 }, 'item')!;
  expect(evaluateGraphV2MapWhere(indexWhere, { alias: 'item', item: 'a', index: 0 })).toBe(false);
  expect(evaluateGraphV2MapWhere(indexWhere, { alias: 'item', item: 'b', index: 1 })).toBe(true);
  // Reject compound expressions, unknown operators, and prototype traversal
  expect(validateGraphV2MapWhere({ left: '$item.role', op: '&&', right: 'admin' }, 'item')).toBeUndefined();
  expect(validateGraphV2MapWhere({ left: '$item.__proto__', op: '==', right: 'x' }, 'item')).toBeUndefined();
  expect(validateGraphV2MapWhere({ left: '$item.role', op: '==', right: 'admin', extra: true }, 'item')).toBeUndefined();
  expect(parseWorkflowFilterWhere("$item.role == 'admin' && $item.active == 'true'", new Set()).ok).toBe(false);
  expect(parseWorkflowFilterWhere("$item.role == 'admin' || $index == 0", new Set()).ok).toBe(false);
  expect(parseWorkflowFilterWhere('($item == "ok")', new Set()).ok).toBe(false);
});

test('Graph v2 capability input binding fails closed when a declared reference is absent', () => {
  expect(() => bindGraphV2NodeInput({ memberId: '$context.memberId' }, {}, {})).toThrow('unbound graph input reference');
  expect(() => bindGraphV2NodeInput('$context', {}, {})).toThrow('unbound graph input reference');
  expect(() => bindGraphV2NodeInput('$input', undefined, {})).toThrow('unbound graph input reference');
  expect(() => bindGraphV2NodeInput('$input.optional', { optional: undefined }, {})).toThrow('unbound graph input reference');
  expect(() => bindGraphV2NodeInput('$prior', {}, { prior: undefined })).toThrow('unbound graph output reference');
  expect(() => bindGraphV2NodeInput('$prior.result', {}, { prior: { result: undefined } })).toThrow('unbound graph input reference');
  expect(() => bindGraphV2NodeInput({ title: '$missing.result.title' }, {}, {})).toThrow('unbound graph output reference');
});

test('optional graph input attachment binding preserves supplied values and omits an absent value', () => {
  const declared = { event: { cardId: '$input.suggestionId', attachments: '$input.attachments?' } };
  const attachments = [{ kind: 'pdf', url: 'https://nexus.test/design.pdf' }];
  expect(bindGraphV2NodeInput(declared, { suggestionId: 's-1', attachments }, {}))
    .toEqual({ event: { cardId: 's-1', attachments } });
  expect(bindGraphV2NodeInput(declared, { suggestionId: 's-1' }, {}))
    .toEqual({ event: { cardId: 's-1' } });
  const absent = bindGraphV2NodeInput({ missing: '$input.absent.nested?', explicit: undefined }, {}, {}) as Record<string, unknown>;
  expect(Object.hasOwn(absent, 'missing')).toBe(false);
  expect(Object.hasOwn(absent, 'explicit')).toBe(true);
  expect(absent.explicit).toBeUndefined();
  expect(() => bindGraphV2NodeInput('$input.__proto__?', {}, {}))
    .toThrow('unbound graph input reference');
  expect(() => bindGraphV2NodeInput('$input.missing.__proto__?', {}, {}))
    .toThrow('unbound graph input reference');
});

test('Graph v2 store writes seal the resolved owner payload and reject another owner', () => {
  const declared = { type: 'store', op: 'upsert', collection: 'suggestions', owner: '$context.memberId',
    key: '$suggestion.id', value: '$suggestion', ownerScoped: true,
    suggestion: { id: 'suggestion-1' }, mapIndex: 0 };
  const graphInput = { context: { memberId: 'member-a' } };
  const sealed = bindGraphV2StoreWriteInput(declared, graphInput, {});
  expect(sealed).toMatchObject({ owner: 'member-a', key: 'suggestion-1', value: { id: 'suggestion-1' },
    __validatedWrite: { owner: 'member-a', key: 'suggestion-1', value: { id: 'suggestion-1' } } });
  expect(sealed).not.toHaveProperty('suggestion');
  expect(() => bindGraphV2StoreWriteInput({ ...declared, owner: 'member-b' }, graphInput, {}))
    .toThrow('invalid owner-scoped graph store write');
  expect(bindGraphV2StoreWriteInput({ ...declared, __validatedWrite: { op: 'upsert', collection: 'suggestions',
    owner: 'member-a', key: 'suggestion-1', value: { id: 'another-suggestion' }, ownerScoped: true } }, graphInput, {}))
    .toMatchObject({ value: { id: 'suggestion-1' }, __validatedWrite: { value: { id: 'another-suggestion' } } });
});
