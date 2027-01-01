import { expect, test } from 'bun:test';
import { asScreen } from './as-screen';

test('a photographed window, phone and whole page keep their shape and get a screen size', () => {
  expect(asScreen({ width: 2880, height: 1800 })).toEqual({ width: 1440, height: 900 });
  expect(asScreen({ width: 1170, height: 2532 })).toEqual({ width: 390, height: 844 });
  expect(asScreen({ width: 1200, height: 6000 })).toEqual({ width: 1200, height: 6000 });
  expect(asScreen({ width: 640, height: 400 })).toEqual({ width: 640, height: 400 });
  expect(asScreen({ width: 0, height: 0 })).toEqual({ width: 240, height: 180 });
});
