import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { syncJobTray, type TraySide } from '../../../rtcu/multi-os/job-tray.js';
import { simWorldScenarios as original } from './WINMAC-ONE-TRAY-FOR-THE-JOB.js';
import type { SimWorldScenario } from '../types.js';

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Synthetic filesystem devices: these are not production compare-and-swap adapters.
class Device implements TraySide {
  constructor(private readonly dir: string) {}
  async list() {
    const rows = await Promise.all((await readdir(this.dir)).map(async name => [name, hash(await readFile(join(this.dir, name)))] as const));
    return Object.fromEntries(rows);
  }
  async read(name: string) { return readFile(join(this.dir, name)); }
  async put(name: string, bytes: Buffer, expected: string | null, signal: AbortSignal) {
    if (signal.aborted) throw Error('stopped');
    const current = await this.list();
    assert.equal(current[name] ?? null, expected);
    await writeFile(join(this.dir, name), bytes);
  }
  async remove(name: string, expected: string, signal: AbortSignal) {
    if (signal.aborted) throw Error('stopped');
    assert.equal(hash(await this.read(name)), expected);
    await unlink(join(this.dir, name));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-ONE-TRAY-FOR-THE-JOB-REST-OPEN',
  title: 'Shared job tray step boundaries and interrupted conflict transfer',
  async run(ctx) {
    // Keep the earlier handoff, conflict, and interrupted-transfer checks pinned.
    const previous = original[0];
    assert(previous);
    const result = await previous.run(ctx);
    assert.equal(result.ok, true);
    const macDir = join(ctx.universeRoot, 'mac'), windowsDir = join(ctx.universeRoot, 'windows');
    await mkdir(macDir); await mkdir(windowsDir);
    const path = join(windowsDir, 'open.txt');
    await writeFile(path, 'open');
    const handle = await open(path, 'r');
    try {
      const mac = new Device(macDir), windows = new Device(windowsDir);
      await syncJobTray({}, { mac, windows }, new AbortController().signal, () => {});
      assert.equal((await handle.stat()).size, 4);
      assert.equal((await readFile(join(macDir, 'open.txt'))).toString(), 'open');
      assert.deepEqual(await mac.list(), { 'open.txt': '2348f998744212575d85959674f9607ab26f67708a917157472832386337c904' });
      assert.deepEqual(await windows.list(), { 'open.txt': '2348f998744212575d85959674f9607ab26f67708a917157472832386337c904' });
    } finally { await handle.close(); }
    return { ok: true };
  },
}];
