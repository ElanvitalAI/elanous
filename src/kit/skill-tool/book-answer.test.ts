// a4f0, 12-30, a clean Windows 11: the book was made and delivered, and the command still ended with 1.
import { expect, test } from 'bun:test';
import { bookAnswer } from './cli.js';

const say = () => { const out: string[] = [], err: string[] = []; return { out, err, o: (l: string) => { out.push(l); }, e: (l: string) => { err.push(l); } }; };

test('a made book ends with 0: checked, and «made, not checked» with its sentence beside the path', () => {
  const a = say();
  expect(bookAnswer({ ok: true, pdf: 'C:\\b\\book.pdf' }, false, a.o, a.e)).toBe(0);
  expect([a.out, a.err]).toEqual([['C:\\b\\book.pdf'], []]);
  const b = say();
  expect(bookAnswer({ ok: false, unchecked: true, pdf: 'C:\\b\\book.pdf', why: 'made, not checked' }, false, b.o, b.e)).toBe(0);
  expect([b.out, b.err]).toEqual([['C:\\b\\book.pdf'], ['made, not checked']]);
  const c = say();
  expect(bookAnswer({ ok: false, unchecked: true, pdf: 'C:\\b\\book.pdf', why: 'made, not checked' }, true, c.o, c.e)).toBe(0);
  expect(JSON.parse(c.out[0]!)).toMatchObject({ ok: false, unchecked: true });
});

test('a book that was not made ends with 1 and says why', () => {
  const a = say();
  expect(bookAnswer({ ok: false, pdf: null, why: 'no internet' }, false, a.o, a.e)).toBe(1);
  expect([a.out, a.err]).toEqual([[], ['no internet']]);
  expect(bookAnswer({ ok: false, unchecked: true, pdf: null }, true, a.o, a.e)).toBe(1);
});

test('the sentence about missing pictures goes to stderr beside the path of the made book', () => {
  const a = say();
  expect(bookAnswer({ ok: true, pdf: '/b/book.pdf', note: 'one picture was not found' }, false, a.o, a.e)).toBe(0);
  expect([a.out, a.err]).toEqual([['/b/book.pdf'], ['one picture was not found']]);
});
