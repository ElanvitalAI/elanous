import { expect, test } from 'bun:test';
import { refusalPlace, reversedRefusal } from './main-repair-refusal.js';

const old = 'expect(pod).not.toContain(openRouterSecret);';
const yes = 'expect(pod).toContain(openRouterSecret);';
test('same secret assertion reversed is stopped, but a moved assertion remains', () => {
  expect(reversedRefusal('src/pod.test.ts', [old], [yes], yes)).toBe(`src/pod.test.ts: ${old} → ${yes}`);
  expect(reversedRefusal('src/pod.test.ts', [old], [yes], `${old}\n${yes}`)).toBeNull();
});
test('ordinary assertions and changed subjects are not stopped', () => {
  expect(reversedRefusal('src/cart.test.ts', ['expect(cart).not.toContain(apple);'], ['expect(cart).toContain(apple);'], '')).toBeNull();
  expect(reversedRefusal('src/pod.test.ts', [old], ['expect(other).toContain(openRouterSecret);'], '')).toBeNull();
  expect(reversedRefusal('src/pod.ts', [old], [yes], '')).toBeNull();
});
test('refusal place reads the installed landing policy', () => {
  expect(refusalPlace('src/pod.test.ts\nexpect(pod).toContain(openRouterSecret);')).toBe(true);
  expect(refusalPlace('src/cart.test.ts\nexpect(cart).toContain(apple);')).toBe(false);
});
