import { expect, test } from 'bun:test';
import { lookPictureOf } from './look-at-this';

test('live capture accepts only an opaque numeric view identity', () => {
  const detail = { id: 'live-test', file: { mime: 'image/png', base64: 'eA==' }, view: { id: '12', title: 'Blue shoes' } };
  expect(lookPictureOf(detail)?.view).toEqual({ id: '12', title: 'Blue shoes' });
  expect(lookPictureOf({ ...detail, view: { id: 'https://shop.example/?key=secret', title: 'Blue shoes' } })?.view).toBeUndefined();
  expect(lookPictureOf({ ...detail, view: { id: '12', title: 'x'.repeat(201) } })?.view).toBeUndefined();
});
