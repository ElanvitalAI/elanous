import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareInstallNowEvent } from './trigger-cli.js';
import { isVerifiedCeoInstallNow } from './rail-landing.js';

const GREEN = 'a'.repeat(40);
let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ceo-install-now-'));
  mkdirSync(join(root, 'land-rail'), { recursive: true });
  writeFileSync(join(root, 'land-rail/installable-main.json'), JSON.stringify({ head: GREEN, passed: [GREEN] }));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('verified CEO install-now ingress', () => {
  test('enqueues rail.now with the newest green SHA for chat and Telegram', () => {
    for (const source of ['chat', 'telegram']) {
      const prepared = prepareInstallNowEvent(root, `${source}.message`, {
        source, actor: 'CEO', verified: true, message: 'install now',
      });
      expect(prepared?.topic).toBe('rail.now');
      expect(prepared?.fields.expected_sha).toBe(GREEN);
      expect(isVerifiedCeoInstallNow(prepared!.fields)).toBe(true);
    }
  });

  test('does not turn an unverified message or CROWN name into an install event', () => {
    expect(prepareInstallNowEvent(root, 'chat.message', {
      source: 'chat', actor: 'CEO', verified: false, message: 'install now',
    })?.topic).toBe('chat.message');
    expect(prepareInstallNowEvent(root, 'telegram.message', {
      source: 'telegram', actor: 'CROWN', verified: true, message: 'install now',
    })?.topic).toBe('telegram.message');
    expect(isVerifiedCeoInstallNow({ source: 'telegram', actor: 'CROWN', verified: true })).toBe(false);
    expect(() => prepareInstallNowEvent(root, 'rail.now', {
      source: 'telegram', actor: 'CEO', verified: false, message: 'install now',
    })).toThrow('not a verified CEO');
  });

  test('does not enqueue when no green commit exists', () => {
    writeFileSync(join(root, 'land-rail/installable-main.json'), JSON.stringify({ passed: [] }));
    expect(prepareInstallNowEvent(root, 'telegram.message', {
      source: 'telegram', actor: 'CEO', verified: true, message: 'install now',
    })).toBeNull();
  });
});
