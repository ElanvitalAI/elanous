import { expect, test } from 'bun:test';
import { parseDrinkOrder } from './guest-drink.js';

test('parses only drink orders, preserving every kind and count', () => {
  expect(parseDrinkOrder('커피 두 잔 주세요')).toEqual({ description: '커피 두 잔' });
  expect(parseDrinkOrder('따뜻한 물 하나랑 커피 하나')).toEqual({ description: '따뜻한 물 한 잔, 커피 한 잔' });
  expect(parseDrinkOrder('two coffees please')).toEqual({ description: '커피 두 잔' });
  expect(parseDrinkOrder('저희 커피 한잔만 부탁드립니다')).toEqual({ description: '커피 한 잔' });
  expect(parseDrinkOrder('커피 이야기 써 줘')).toBeNull();
  expect(parseDrinkOrder('맥주 한 잔 주세요')).toBeNull();
  expect(parseDrinkOrder('커피 한 잔 주세요 그리고 노래해 줘')).toBeNull();
});
