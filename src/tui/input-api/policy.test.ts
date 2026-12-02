// ELN-INPUT-API §2 — graphs/policies/eln-input.yaml loads, and a malformed pack throws naming the field.
import { expect, test } from 'bun:test';
import { loadElnInputPolicy, parseElnInputPolicy } from './policy.js';

const good = [
  'version: 1',
  'eln_input:',
  '  paste_inline_max_bytes: 4096',
  '  typing_quiet_ms: 2000',
  '  queue_max: 20',
  '  request_max_bytes: 8388608',
  '  paste_dir: eln-input',
].join('\n');

test('the shipped pack loads with the four spec fields and the request bound', () => {
  // 출처: 내부 문서 `ELN-INPUT-API` §2 — the policy pack graphs/policies/eln-input.yaml (values as shipped)
  expect(loadElnInputPolicy()).toEqual({ pasteInlineMaxBytes: 4096, typingQuietMs: 2000, queueMax: 20, requestMaxBytes: 8388608, pasteDir: 'eln-input' });
});

test('a well-formed pack parses', () => {
  expect(parseElnInputPolicy(good).pasteDir).toBe('eln-input');
});

test('a malformed pack throws naming the field', () => {
  expect(() => parseElnInputPolicy(good.replace('version: 1', 'version: 2'))).toThrow('eln-input policy: version must be 1');
  expect(() => parseElnInputPolicy('version: 1\n')).toThrow('eln-input policy: eln_input must be a mapping');
  expect(() => parseElnInputPolicy(good.replace('typing_quiet_ms: 2000', 'typing_quiet_ms: soon')))
    .toThrow('eln-input policy: eln_input.typing_quiet_ms must be a positive integer');
  expect(() => parseElnInputPolicy(good.replace('  queue_max: 20\n', '')))
    .toThrow('eln-input policy: eln_input.queue_max must be a positive integer');
  expect(() => parseElnInputPolicy(good.replace('paste_inline_max_bytes: 4096', 'paste_inline_max_bytes: 0')))
    .toThrow('eln-input policy: eln_input.paste_inline_max_bytes must be a positive integer');
  expect(() => parseElnInputPolicy(good.replace('request_max_bytes: 8388608', 'request_max_bytes: -1')))
    .toThrow('eln-input policy: eln_input.request_max_bytes must be a positive integer');
  expect(() => parseElnInputPolicy(good.replace('paste_dir: eln-input', 'paste_dir: ../outside')))
    .toThrow('eln-input policy: eln_input.paste_dir must be a relative path inside the state root');
  expect(() => parseElnInputPolicy(good.replace('paste_dir: eln-input', 'paste_dir: /tmp/x')))
    .toThrow('eln-input policy: eln_input.paste_dir must be a relative path inside the state root');
});
