import { expect, test } from 'bun:test';
import { checkPage } from './page-check';

test('a failed page check removes its temporary style and restores the scroll', () => {
  const keys = ['document', 'scrollX', 'scrollY', 'scrollTo'] as const;
  const saved = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  let removed = false;
  const calls: number[][] = [];
  const style = { textContent: '', remove: () => { removed = true; } };
  const doc = {
    createElement: (tag: string) => tag === 'canvas' ? { getContext: () => null } : style,
    head: { append: () => {} },
    get documentElement(): never { throw new Error('page changed'); },
  };
  try {
    for (const [key, value] of Object.entries({ document: doc, scrollX: 11, scrollY: 17, scrollTo: (...xy: number[]) => calls.push(xy) })) {
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    expect(() => checkPage()).toThrow('page changed');
    expect(removed).toBe(true);
    expect(calls).toEqual([[11, 17]]);
  } finally {
    keys.forEach((key, i) => { const descriptor = saved[i]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
  }
});
