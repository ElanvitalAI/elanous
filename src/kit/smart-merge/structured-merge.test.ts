import { describe, expect, test } from 'bun:test';
import { mergeJson, validStructured } from './structured-merge.js';

describe('structured merge safety', () => {
  test('identical concurrent array additions occur once and parse', () => {
    const result = mergeJson('{"rows":[{"id":0}]}', '{"rows":[{"id":0},{"id":1}]}', '{"rows":[{"id":0},{"id":1}]}');
    expect(result).not.toBeNull();
    expect(JSON.parse(result!)).toEqual({ rows: [{ id: 0 }, { id: 1 }] });
  });
  test('different changes to the same key are refused', () => {
    expect(mergeJson('{"key":0}', '{"key":1}', '{"key":2}')).toBeNull();
  });
  test('different added keys are retained', () => {
    expect(JSON.parse(mergeJson('{}', '{"a":1}', '{"b":2}')!)).toEqual({ a: 1, b: 2 });
  });
  test('malformed JSON and YAML, including duplicate YAML keys, are refused', () => {
    expect(validStructured('x.json', '{"a":1,}')).toBe(false);
    expect(validStructured('x.yaml', 'a: [')).toBe(false);
    expect(validStructured('x.yml', 'a: 1\na: 2\n')).toBe(false);
  });
});
