import { describe, expect, test } from 'bun:test';
import { sitesInRequest } from './request-sites';

describe('sitesInRequest', () => {
  test('returns distinct origins in order', () => {
    expect(sitesInRequest('Read https://shop.example/a, then https://other.example/x and https://shop.example/b.')).toEqual(['https://shop.example', 'https://other.example']);
  });
  test('rejects credentials and invalid addresses', () => {
    expect(sitesInRequest('https://user:pass@shop.example https://:bad http://safe.example:8080/path')).toEqual(['http://safe.example:8080']);
  });
  test('no address produces no sites', () => {
    expect(sitesInRequest('Put the price in the sheet')).toEqual([]);
  });
});
