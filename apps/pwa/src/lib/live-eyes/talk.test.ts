import { describe, expect, test } from 'bun:test';
import {
  FACT_NOTE_MAX,
  FACT_STORAGE_KEY,
  factKeyOf,
  forgetStoredFacts,
  formatFactNote,
  recordConfirmedFact,
  type ConfirmedFact,
} from './talk';

describe('live-eyes consolidated fact list', () => {
  test('C4: corrected number replaces prior value with the same key and appears once', () => {
    let facts: ConfirmedFact[] = [];
    facts = recordConfirmedFact(facts, { text: 'Price: 129000 won', source: 'card', settledAt: 100 });
    facts = recordConfirmedFact(facts, { text: 'No, the price is 135000 won.', source: 'person', settledAt: 200 });
    expect(facts).toHaveLength(1);
    expect(facts[0]?.key).toBe('price');
    expect(facts[0]?.text).toBe('No, the price is 135000 won.');
    const note = formatFactNote(facts);
    expect(note).toContain('135000');
    expect(note).not.toContain('129000');
  });

  test('C3: evicts oldest settled job first when exceeding one note capacity', () => {
    let facts: ConfirmedFact[] = [];
    for (let i = 1; i <= 10; i += 1) {
      facts = recordConfirmedFact(facts, {
        text: `Job${i}: ${1000 + i} items confirmed with extra detail padding for capacity`,
        source: 'card',
        settledAt: i * 100,
      });
    }
    const note = formatFactNote(facts);
    expect(note.length).toBeLessThanOrEqual(FACT_NOTE_MAX);
    expect(note).not.toContain('Job1:');
    expect(note).toContain('Job10:');
  });

  test('what an older version stored is taken away, and storage that fails stops nothing', () => {
    const store = new Map([[FACT_STORAGE_KEY, '[]'], ['other', '1']]);
    forgetStoredFacts({ getItem: (k) => store.get(k) ?? null, setItem: () => {}, removeItem: (k) => { store.delete(k); } });
    expect([...store.keys()]).toEqual(['other']);
    forgetStoredFacts({ getItem: () => null, setItem: () => {}, removeItem: () => { throw new Error('blocked'); } });
    expect(FACT_STORAGE_KEY).toBe('live-eyes.facts.v1');
    expect(factKeyOf('  Yes, Total: 42 items  ')).toBe('total');
  });

  test('a phone number, code, card or key is not kept, and takes the beginning of its own sentence with it', () => {
    const kept = recordConfirmedFact([], { text: 'Price: 129000 won', source: 'card', settledAt: 1 });
    const begun = recordConfirmedFact(kept, { text: '네, 내 전화는 02', source: 'person', settledAt: 2 });
    expect(begun).toHaveLength(2);
    expect(recordConfirmedFact(begun, { text: `네, 내 전화는 ${['02', '000', '4321'].join(' ')}`, source: 'person', settledAt: 3 })).toEqual(kept);
    expect(recordConfirmedFact(kept, { text: '인증번호: 730194', source: 'card', settledAt: 3 })).toEqual(kept);
  });
});
