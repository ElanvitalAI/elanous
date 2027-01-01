import { expect, test } from 'bun:test';
import { FALLBACK_PLAIN_TITLE, plainTitle } from './plain-title.js';

test('plainTitle strips Korean and English inner words, seat names, and graph names', () => {
  expect(plainTitle('환영 문구 작성 및 사람 확인')).toBe('환영 문구');
  expect(plainTitle('[CMO] 안내 문구 (short-text) 초안', { seat: 'CMO', graphId: 'short-text' })).toBe('안내 문구');
  expect(plainTitle('COO: 행사 소식 초안 작성', { seat: 'COO' })).toBe('행사 소식');
  expect(plainTitle('Welcome note draft and human approval')).toBe('Welcome note');
  expect(plainTitle('CMO welcome banner (short-text) draft', { seat: 'CMO', graphId: 'short-text' })).toBe('welcome banner');
});

test('plainTitle falls back to 글 한 편 when nothing sensible remains', () => {
  for (const raw of ['', '   ', '작성', '초안', '작성 및 사람 확인', 'Draft and human approval', 'CMO short-text 초안', '· - ()']) {
    expect(plainTitle(raw, { seat: 'CMO', graphId: 'short-text' })).toBe(FALLBACK_PLAIN_TITLE);
  }
});

test('plainTitle is deterministic, idempotent, and handles NFD Hangul', () => {
  const nfd = '환영 문구 작성 및 사람 확인'.normalize('NFD');
  const once = plainTitle(nfd);
  expect(once).toBe('환영 문구');
  expect(plainTitle(once)).toBe(once);
});
