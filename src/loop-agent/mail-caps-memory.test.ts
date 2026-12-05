import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileAgentMemory, readPendingVoiceDigest, voiceDigestBounds } from './memory';

test('voice digest survives restart at 101 records and over 256 KiB UTF-8', () => {
  const root = mkdtempSync(join(tmpdir(), 'voice-digest-'));
  const mem = fileAgentMemory(root, 'HAND-16', 'TC');
  const state = mem.readState();
  const written = Array.from({ length: 101 }, (_, i) => ({ at: new Date(i * 1000).toISOString(), from: 'UX', ref: `msg:${i}`, body: `${i}:` + '한'.repeat(900) }));
  state.voiceDigest = written;
  expect(Buffer.byteLength(JSON.stringify(written), 'utf8')).toBeGreaterThan(256 * 1024);
  mem.writeState(state);
  const reopened = fileAgentMemory(root, 'HAND-16', 'TC');
  const inline = reopened.readState().voiceDigest ?? [];
  expect(inline.length).toBeLessThanOrEqual(voiceDigestBounds.items);
  expect(Buffer.byteLength(JSON.stringify(inline), 'utf8')).toBeLessThanOrEqual(voiceDigestBounds.utf8Bytes);
  const recovered = readPendingVoiceDigest(reopened);
  expect(recovered.map(x => x.ref)).toEqual(written.map(x => x.ref));
  expect(recovered.map(x => x.body)).toEqual(written.map(x => x.body));
});

test('failed state write preserves previously committed digest', () => {
  const root = mkdtempSync(join(tmpdir(), 'voice-digest-fail-'));
  const mem = fileAgentMemory(root, 'HAND-16', 'TC');
  const state = mem.readState();
  state.voiceDigest = [{ at: new Date(0).toISOString(), from: 'UX', ref: 'msg:1', body: 'must survive' }];
  mem.writeState(state);
  mkdirSync(join(mem.root, `state.json.${process.pid}.tmp`));
  state.voiceDigest.push({ at: new Date(1).toISOString(), from: 'UX', ref: 'msg:2', body: 'retry required' });
  expect(() => mem.writeState(state)).toThrow();
  expect(fileAgentMemory(root, 'HAND-16', 'TC').readState().voiceDigest).toEqual([state.voiceDigest[0]]);
});
