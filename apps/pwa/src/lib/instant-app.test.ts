import { expect, test } from 'bun:test';
import { instantAppDoc, instantAppOf, speechCutter } from './instant-app';

const tone = (ms: number, loud: number): Uint8Array => { const pcm = new Int16Array(16 * ms); for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.sin(i / 5) * 32767 * loud; return new Uint8Array(pcm.buffer); };

test('a finished app block has a name, a half one has none', () => {
  const page = '<!doctype html><html><head><meta name="elanous-app" content="translator"><title>실시간 번역기</title></head><body></body></html>';
  expect(instantAppOf(page)).toMatchObject({ slug: 'translator', title: '실시간 번역기' });
  expect(instantAppOf(page.slice(0, -4))).toBeNull();
  expect(instantAppOf('<html></html>')).toBeNull();
});

test('the page gets the bridge after the closed policy and before its own words', () => {
  const doc = instantAppDoc('<!doctype html><html><body><script>own()</script></body></html>');
  expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('window.elanous='));
  expect(doc.indexOf('window.elanous=')).toBeLessThan(doc.indexOf('own()'));
  expect(doc).toContain("connect-src 'none'");
});

test('a pause ends a sentence, a click of the table is not one, a long talk is cut', () => {
  const pieces: number[] = [];
  const cutter = speechCutter(one => pieces.push(one.byteLength / 32));
  const push = (ms: number, loud: number) => { for (let at = 0; at < ms; at += 20) cutter.push(tone(20, loud)); };
  const spokenMs = 1000;
  push(400, 0.001); push(spokenMs, 0.3); push(700, 0.001);
  expect(pieces).toHaveLength(1);
  expect(pieces[0]! > spokenMs).toBe(true);
  push(100, 0.3); push(700, 0.001);
  expect(pieces).toHaveLength(1);
  push(9500, 0.3);
  expect(pieces).toHaveLength(2);
  cutter.end();
  expect(pieces).toHaveLength(3);
});
