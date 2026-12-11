import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wakeRecipient } from '../../../loops/msg-wake.js';

test('TC signal failure on a non-opted-in pane is surfaced with a next action', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wake-tc-'));
  const warnings: string[] = [];
  try {
    const outcome = await wakeRecipient('TC', 1, { from: 'OP', kind: 'request' }, {
      stateRoot: root, seatStateRoot: root, live: true,
      readRegistry: () => ({ status: 'absent' }),
      listPtys: () => [{ id: 'pane', nickname: 'tc', alive: true, turnState: 'idle' }],
      listHerdrPanes: () => [{ paneId: 'w1:p1', title: 'eln | TC', cwd: '/x/seats/TC', status: 'idle' }], hasOptIn: () => false,
      touchWakeSignal: () => { throw new Error('disk full'); },
      warn: line => warnings.push(line),
    });
    expect(outcome).toMatchObject({ result: 'skipped', reason: 'human-pane-no-opt-in', agentSignal: 'wake-signal-failed:tc-super-agent:disk full' });
    expect(warnings.join('\n')).toContain('wake-signal-failed:tc-super-agent:disk full');
    expect(warnings.join('\n')).toContain('eln msg list --to TC');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('TC no-opt-in still signals the owner, while replies do not wake', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wake-tc-'));
  const touches: string[] = [];
  const warnings: string[] = [];
  try {
    const deps = {
      stateRoot: root, seatStateRoot: root, live: true,
      readRegistry: () => ({ status: 'absent' as const }),
      listHerdrPanes: () => [{ paneId: 'w1:p1', title: 'eln | TC', cwd: '/x/seats/TC', status: 'idle' }],
      hasOptIn: () => false,
      touchWakeSignal: (id: string) => { touches.push(id); },
      warn: (line: string) => { warnings.push(line); },
    };
    const delivered = await wakeRecipient('TC', 1, { from: 'OP', kind: 'request' }, deps);
    expect(delivered).toMatchObject({ result: 'skipped', reason: 'human-pane-no-opt-in', agentSignal: 'wake-signal:tc-super-agent' });
    expect(touches).toEqual(['tc-super-agent']);
    expect(warnings).toEqual([]);
    const reply = await wakeRecipient('TC', 2, { from: 'OP', kind: 'reply' }, deps);
    expect(reply).toMatchObject({ result: 'skipped-reply', reason: 'kind=reply' });
    expect(touches).toEqual(['tc-super-agent']);
    expect(warnings).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('another address retains its prior failure outcome without the TC warning', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wake-other-'));
  const warnings: string[] = [];
  try {
    const outcome = await wakeRecipient('UX', 1, { from: 'OP', kind: 'request' }, {
      stateRoot: root, seatStateRoot: root, live: true,
      readRegistry: () => ({ status: 'absent' }),
      listHerdrPanes: () => [{ paneId: 'w1:p1', title: 'eln | UX', cwd: '/x/seats/UX', status: 'idle' }],
      hasOptIn: () => false,
      touchWakeSignal: () => { throw new Error('disk full'); },
      warn: line => warnings.push(line),
    });
    expect(outcome).toMatchObject({ result: 'skipped', reason: 'human-pane-no-opt-in', agentSignal: 'wake-signal-failed:ux-super-agent:disk full' });
    expect(warnings).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
