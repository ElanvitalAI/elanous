import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from './body.js';
import { fileMemory } from './memory.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function setup(owner = 'TC') {
  const root = mkdtempSync(join(tmpdir(), 'judge-dsp-return-')); roots.push(root);
  const cell = { id: 'MISSING-PROOF-E4', status: 'yellow', owner, title: 'Missing evidence', doneCriterion: 'Confirm the result' };
  const requests: string[] = [];
  let fail = true;
  const ports = { memory: fileMemory(root), merged: new Set(), readCell: () => cell, freshFacts: () => new Map(),
    sign: () => { throw new Error('unexpected sign'); }, expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
    post: (_key: string, to: string, body: string) => {
      if (!body.startsWith('Evidence command missing for MISSING-PROOF-E4.')) return 100;
      if (to === 'DSP' && fail) return null;
      requests.push(to); return requests.length;
    },
  } as unknown as ButlerPorts;
  const tick = (minute: number) => runTick({ now: new Date(Date.UTC(2026, 11, 24, 0, minute)), version: '0.4.27', cells: [cell], prFacts: new Map(), holds: [], blocks: [], hands: [] }, ports);
  return { tick, requests, recover: () => { fail = false; } };
}

test('failed DSP delivery remains pending; retry reaches DSP once without repeating other recipients', async () => {
  const w = setup();
  await w.tick(0);
  expect(w.requests.sort()).toEqual(['BRD', 'TC']);
  w.recover(); await w.tick(1); await w.tick(2);
  expect(w.requests.sort()).toEqual(['BRD', 'DSP', 'TC']);
});

test('DSP as owner gets one request, not two', async () => {
  const w = setup('DSP'); w.recover();
  await w.tick(0); await w.tick(1);
  expect(w.requests.sort()).toEqual(['BRD', 'DSP']);
});
