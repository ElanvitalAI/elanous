import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GoalContract } from '../goal-contract/index.js';
import { liveProofState, writeDeviceReceipt } from './live-proof.js';

const before = process.env.ELANOUS_SEAT_STATE, dirs: string[] = [];
afterEach(() => { if (before === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = before; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('a run on a server needs a receipt with its device and build, and is no real device', () => {
  const root = mkdtempSync(join(tmpdir(), 'server-kind-')); dirs.push(root); process.env.ELANOUS_SEAT_STATE = root;
  const log = join(root, 'run.log'); writeFileSync(log, 'three portals passed'); mkdirSync(join(root, 'runs'));
  const cell = (doneCriterion: string, evidence = '') => ({ id: 'PORTAL-PACK', doneCriterion, evidence, contract: { core: [], edges: [], live_proof: [{ kind: 'server', what: 'the app on a server' }] } as unknown as GoalContract });
  const criterion = 'three recipes pass in the shipped app on a server';
  expect(liveProofState(cell(criterion))).toMatchObject({ state: 'wait', wait: 'live-proof', kinds: ['server'] });
  // a plain file is not a receipt
  expect(liveProofState(cell(criterion, `실제 증명 server — file:${log} · 칸 PORTAL-PACK · rc 0`)).state).toBe('wait');
  expect(() => writeDeviceReceipt({ cell: 'PORTAL-PACK', kind: 'server', device: 'server-a', build: '', passed: true, log, at: new Date() })).toThrow();
  const line = writeDeviceReceipt({ cell: 'PORTAL-PACK', kind: 'server', device: 'server-a', build: '0.4.25 138b8497b466', passed: true, log, at: new Date() });
  expect(liveProofState(cell(criterion, line)).state).toBe('met');
  // the same receipt does not answer a sentence that asks for a real device
  expect(liveProofState(cell('실기 증명: a screen of the app on Windows', line))).toMatchObject({ state: 'wait', wait: 'live-unknown' });
  // «three times on a device» asks nothing more of the server run next to it
  const both = { ...cell('실기 3회 연속 통과', line), contract: { core: [], edges: [], live_proof: [{ kind: 'server', what: 'the app on a server' }, { kind: 'windows', what: 'the app on a device' }] } as unknown as GoalContract };
  expect(liveProofState(both)).toMatchObject({ state: 'wait', wait: 'live-proof', kinds: ['windows'] });
});
