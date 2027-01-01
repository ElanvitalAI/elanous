import { expect, test } from 'bun:test';
import { hueBridgeAddress } from './hue.js';

test('accepts only a bridge response pointing at its sender', () => {
  expect(hueBridgeAddress('HTTP/1.1 200 OK\r\nhue-bridgeid: ABC\r\nLOCATION: http://192.168.1.2/description.xml\r\n', '192.168.1.2')).toBe('192.168.1.2');
  expect(hueBridgeAddress('LOCATION: http://192.168.1.3/\r\nhue-bridgeid: ABC\r\n', '192.168.1.2')).toBeUndefined();
  expect(hueBridgeAddress('LOCATION: http://192.168.1.2/\r\n', '192.168.1.2')).toBeUndefined();
  expect(hueBridgeAddress('', '192.168.1.2')).toBeUndefined();
});

import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { getSecretAsync, useBackend } from '../nexus/config/secrets.js';
import { addHueBridge, createHueButtonHandler, readHueButtonsConfig, readHueUnknownButtons, readScreensPaused, reportHueStatus } from './hue.js';

test('the button timeout waits one minute and saves nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hue-test-'));
  setElanousConfigDir(root); useBackend('file');
  let now = 0, calls = 0;
  const output: string[] = [];
  try {
    await expect(addHueBridge({ discover: async () => ['192.168.1.2'], now: () => now, sleep: async (ms) => { now += ms; }, print: (line) => output.push(line), fetch: async (url) => {
      if (url.endsWith('/api/config')) return Response.json({ bridgeid: '001788FFFE123456' });
      calls++; return Response.json([{ error: { type: 101 } }]);
    } })).rejects.toThrow('Hue pairing timed out after one minute; no key was saved.');
    expect(now).toBe(60_000);
    expect(calls).toBe(60);
    expect(output).toEqual(['Please press the button on the Hue bridge.']);
    expect(await getSecretAsync('home.hue.bridge')).toBeUndefined();
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('a malformed pairing response fails without saving', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hue-test-'));
  setElanousConfigDir(root); useBackend('file');
  try {
    await expect(addHueBridge({ discover: async () => ['192.168.1.2'], print: () => {}, fetch: async (url) => url.endsWith('/api/config') ? Response.json({ bridgeid: '001788FFFE123456' }) : Response.json([]) })).rejects.toThrow('invalid pairing response');
    expect(await getSecretAsync('home.hue.bridge')).toBeUndefined();
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('button presses start one drink with the place, coalesce five fast presses, toggle pause, and report unknown buttons', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hue-btn-test-'));
  let now = 1_000;
  const drinks: string[] = [];
  const pauses: boolean[] = [];
  try {
    const handler = createHueButtonHandler({
      root,
      buttons: { 'btn-bar': '바' },
      now: () => now,
      startDrink: (place) => { drinks.push(place); },
      onPauseChange: (paused) => { pauses.push(paused); },
    });

    // C1: One press starts exactly one drink with the place name
    expect(handler.handle({ id: 'btn-bar', event: 'initial_press' })).toEqual({ action: 'ignored' });
    expect(handler.handle({ id: 'btn-bar', event: 'short_release' })).toEqual({ action: 'drink', place: '바' });
    expect(drinks).toEqual(['바']);

    // C3: Five fast presses produce one coffee
    now += 6_000;
    for (let i = 0; i < 5; i++) {
      now += 100;
      handler.handle({ id: 'btn-bar', event: 'short_release' });
    }
    expect(drinks).toEqual(['바', '바']);

    // C2: Long press pauses all screens, next long press resumes them
    expect(handler.handle({ id: 'btn-bar', event: 'initial_press' })).toEqual({ action: 'ignored' });
    expect(handler.handle({ id: 'btn-bar', event: 'long_press' })).toEqual({ action: 'pause', place: '바' });
    expect(handler.handle({ id: 'btn-bar', event: 'long_release' })).toEqual({ action: 'ignored' });
    expect(readScreensPaused(root)).toBe(true);
    expect(handler.handle({ id: 'btn-bar', event: 'long_release' })).toEqual({ action: 'resume', place: '바' });
    expect(readScreensPaused(root)).toBe(false);
    expect(pauses).toEqual([true, false]);

    // C4: Unknown button does nothing and is named in eln home hue
    expect(handler.handle({ id: 'btn-mystery', event: 'short_release' })).toEqual({ action: 'unknown' });
    expect(drinks).toEqual(['바', '바']);
    expect(readScreensPaused(root)).toBe(false);
    expect(readHueUnknownButtons(root).map((b) => b.id)).toEqual(['btn-mystery']);

    const lines: string[] = [];
    await reportHueStatus({ root, discover: async () => ['192.168.1.2'], print: (line) => lines.push(line) });
    expect(lines).toEqual(['Hue bridge found at 192.168.1.2.', 'Unknown button: btn-mystery']);

    // Unread / corrupt state files throw instead of returning empty/false
    mkdirSync(join(root, 'device-door'), { recursive: true });
    writeFileSync(join(root, 'device-door', 'hue-buttons.json'), '{bad');
    expect(() => readHueButtonsConfig(root)).toThrow('Could not read Hue button configuration.');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
