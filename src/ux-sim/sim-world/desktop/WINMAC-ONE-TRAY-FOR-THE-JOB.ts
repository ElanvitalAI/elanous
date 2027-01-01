import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { syncJobTray, type TraySide, type TrayList, type TrayTransfer } from '../../../rtcu/multi-os/job-tray.js';
import type { SimWorldScenario } from '../types.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Synthetic device answers. An exclusively open Windows file cannot be read.
class Device implements TraySide {
  files = new Map<string, Buffer>();
  locked = false;
  stopDuringPut: AbortController | undefined;
  async list(): Promise<TrayList> { return Object.fromEntries([...this.files].map(([n, b]) => [n, digest(b)])); }
  async read(name: string): Promise<Buffer> {
    if (this.locked) throw Error('Expected a readable file; observed Windows file still open');
    const bytes = this.files.get(name);
    if (!bytes) throw Error(`Expected file ${name}; observed missing file`);
    return Buffer.from(bytes);
  }
  async put(name: string, bytes: Buffer, expected: string | null, signal: AbortSignal) {
    const current = this.files.get(name);
    assert.equal(current ? digest(current) : null, expected, `Expected destination digest ${expected}; observed ${current ? digest(current) : null}`);
    if (this.stopDuringPut) this.stopDuringPut.abort();
    if (signal.aborted) throw Error('Expected an active transfer; observed stop');
    this.files.set(name, Buffer.from(bytes));
  }
  async remove(name: string, expected: string, signal: AbortSignal) {
    if (signal.aborted) throw Error('Expected an active removal; observed stop');
    const current = this.files.get(name);
    assert.equal(current && digest(current), expected, `Expected original digest ${expected}; observed ${current && digest(current)}`);
    this.files.delete(name);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-ONE-TRAY-FOR-THE-JOB',
  title: 'One job tray crosses step boundaries without losing concurrent edits',
  async run(ctx) {
    const mac = new Device(), windows = new Device(), sides = { mac, windows };
    const lines: TrayTransfer[] = [];
    let base: TrayList = {};
    const sync = async () => {
      base = await syncJobTray(base, sides, new AbortController().signal, line => lines.push(line));
      assert.deepEqual(await mac.list(), await windows.list(), `Expected identical file lists and digests; observed ${JSON.stringify([await mac.list(), await windows.list()])}`);
    };
    const has = (device: Device, name: string, expected: string) => assert.equal(device.files.get(name)?.toString(), expected, `Expected ${name} to contain ${expected}; observed ${device.files.get(name)?.toString() ?? 'missing'}`);
    windows.files.set('표.xlsx', Buffer.from('table'));
    await sync();
    has(mac, '표.xlsx', 'table');
    mac.files.set('사진.png', Buffer.from('picture'));
    await sync();
    has(windows, '사진.png', 'picture'); has(windows, '표.xlsx', 'table');
    windows.files.set('결과.txt', Buffer.from('used table and picture'));
    windows.files.set('표.xlsx', Buffer.from('windows edit'));
    mac.files.set('표.xlsx', Buffer.from('mac edit'));
    await sync();
    has(mac, '표.xlsx (Mac)', 'mac edit'); has(windows, '표.xlsx (Windows)', 'windows edit');
    has(mac, '결과.txt', 'used table and picture');
    mac.files.set('마침.txt', Buffer.from('finished'));
    await sync();
    has(windows, '마침.txt', 'finished');
    assert(lines.length > 0, `Expected transfer timeline entries; observed ${lines.length}`);
    assert(lines.every(line => line.bytes > 0 && /^[a-f0-9]{64}$/.test(line.sha256)), `Expected checked transfer observations; observed ${JSON.stringify(lines)}`);

    const lockedMac = new Device(), lockedWindows = new Device();
    lockedWindows.files.set('열림.txt', Buffer.from('open')); lockedWindows.locked = true;
    await assert.rejects(syncJobTray({}, { mac: lockedMac, windows: lockedWindows }, new AbortController().signal, () => {}), /still open/, 'Expected open file to block synchronization; observed success or another failure');
    assert.equal(lockedMac.files.size, 0, `Expected no partial file; observed ${lockedMac.files.size}`);
    lockedWindows.locked = false;
    await syncJobTray({}, { mac: lockedMac, windows: lockedWindows }, new AbortController().signal, () => {});
    has(lockedMac, '열림.txt', 'open');

    const stoppedMac = new Device(), stoppedWindows = new Device(), stop = new AbortController();
    stoppedWindows.files.set('중단.txt', Buffer.from('safe')); stoppedMac.stopDuringPut = stop;
    await assert.rejects(syncJobTray({}, { mac: stoppedMac, windows: stoppedWindows }, stop.signal, () => {}), /stop/, 'Expected stopped transfer to fail; observed success or another failure');
    has(stoppedWindows, '중단.txt', 'safe');
    assert.equal(stoppedMac.files.has('중단.txt'), false, `Expected no published partial file; observed ${stoppedMac.files.has('중단.txt')}`);
    // Stop during the first conflict copy: neither independently edited original
    // may disappear or be overwritten, even though the step cannot complete.
    const conflictMac = new Device(), conflictWindows = new Device(), conflictStop = new AbortController();
    conflictMac.files.set('draft.txt', Buffer.from('mac edit'));
    conflictWindows.files.set('draft.txt', Buffer.from('windows edit'));
    conflictWindows.stopDuringPut = conflictStop;
    await assert.rejects(syncJobTray({}, { mac: conflictMac, windows: conflictWindows }, conflictStop.signal, () => {}), /stop/);
    assert.equal(conflictStop.signal.aborted, true);
    has(conflictMac, 'draft.txt', 'mac edit');
    has(conflictWindows, 'draft.txt', 'windows edit');
    assert.equal(conflictWindows.files.has('draft.txt (Mac)'), false);
    ctx.recorder.event('desktop.job-tray', { seed: ctx.seed, transfers: lines.length });
    return { ok: true };
  },
}];
