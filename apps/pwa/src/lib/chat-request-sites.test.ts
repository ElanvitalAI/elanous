import { expect, test } from 'bun:test';
import { parseFillRequest } from './chat-screen-gate';

test('a site-to-sheet request enters the sheet route', () => {
  expect(parseFillRequest('put the price from https://shop.example into the sheet')).toEqual({
    app: 'EXCEL', say: 'put the price from https://shop.example into the sheet', irreversible: [],
  });
  expect(parseFillRequest('put the book on the sheet')).toBeNull();
});
