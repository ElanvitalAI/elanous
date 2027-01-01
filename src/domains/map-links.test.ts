import { expect, test } from 'bun:test';
import { appleMap, kakaoMap, naverMap } from './map-links';

test('map links encode punctuation and search for an address without a point', () => {
  const p = { name: '서울, 카페/집', address: '서울 종로구', lat: 37.5, lng: 127 };
  expect(kakaoMap(p)).toBe('https://map.kakao.com/link/map/%EC%84%9C%EC%9A%B8%2C%20%EC%B9%B4%ED%8E%98%2F%EC%A7%91,37.5,127');
  expect(new URL(appleMap(p)).searchParams.get('q')).toBe(p.name);
  expect(new URL(naverMap(p, true)).searchParams.get('name')).toBe(p.name);
  expect(naverMap(p, true)).toContain('S.browser_fallback_url=');
  const noPoint = { ...p, lat: null, lng: null };
  expect(new URL(kakaoMap(noPoint)).searchParams.get('q')).toBe(p.address);
  expect(new URL(appleMap(noPoint)).searchParams.get('q')).toBe(p.address);
  expect(decodeURIComponent(naverMap(noPoint, false))).toContain(p.address);
});
