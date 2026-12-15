import { expect, test } from 'bun:test';
import { stateDirSourceForChild } from './state-dir-source.js';

test('Windows separator variants inherit only the same parent stamp', () => {
  const env = { ...process.env, NODE_ENV: 'test', ELANOUS_STATE_DIR: 'C:/Users/홍길동', ELANOUS_STATE_DIR_SOURCE: 'test' };
  expect(stateDirSourceForChild('C:\\Users\\홍길동', env, 'win32')).toBe('test');
  expect(stateDirSourceForChild('D:\\Users\\홍길동', env, 'win32')).toBe('explicit');
  expect(stateDirSourceForChild('C:\\Users\\홍길동', env, 'linux')).toBe('explicit');
});
