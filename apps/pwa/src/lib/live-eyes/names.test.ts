import { describe, expect, test } from 'bun:test';
import { correctedNames, rememberCorrection } from './names';

function store() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

describe('live talk local corrections', () => {
  test('a single corrected word appears only after two corrections and survives another reader', () => {
    const storage = store();
    rememberCorrection(storage, 'release open', '릴리스 open');
    expect(correctedNames(storage)).toEqual([]);
    rememberCorrection(storage, 'release open', '릴리스 open');
    expect(correctedNames(storage)).toEqual(['릴리스']);
  });
  test('does not learn whole sentences or changed actions', () => {
    const storage = store();
    rememberCorrection(storage, 'delete this project', 'open that project');
    rememberCorrection(storage, 'delete this project', 'open that project');
    expect(correctedNames(storage)).toEqual([]);
  });
});
