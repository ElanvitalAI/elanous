import { expect, test } from 'bun:test';
import { isOwnWindow } from './own-window.js';

test('a service takes the windows that name it, and those that name none', () => {
  const own = ['http://127.0.0.1:31415', 'https://mac.example.ts.net'];
  expect(['http://127.0.0.1:31415', 'http://localhost:31415/app/chat', 'https://mac.example.ts.net/app', undefined].map((service) => isOwnWindow(service, own))).toEqual([true, true, true, true]);
  expect(['http://127.0.0.1:49820', 'https://other.example.ts.net', 'https://127.0.0.1', 'no address', null].map((service) => isOwnWindow(service, own))).toEqual([false, false, false, false, false]);
  // A test folder without a service of its own takes no window that names one; the person's own command takes any.
  expect([isOwnWindow('http://127.0.0.1:31415', []), isOwnWindow('http://127.0.0.1:31415', null)]).toEqual([false, true]);
});
