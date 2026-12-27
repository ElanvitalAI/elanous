import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { confirmStyleGuide, confirmedStyleGuide, saveStyleGuide } from './style-guide-store.js';

const roots: string[] = [];
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'style-guides-')); roots.push(dir); return dir; };
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('project style guide confirmations', () => {
  test('a partial write cannot publish a draft or confirmation and retry recovers', () => {
    const dir = root();
    const moduleUrl = new URL('./style-guide-store.ts', import.meta.url).href;
    const crash = (operation: 'save' | 'confirm', hash = '') => spawnSync(process.execPath, ['-e', `
      import { mock } from 'bun:test';
      const fs = await import('node:fs');
      const write = fs.writeFileSync;
      mock.module('node:fs', () => ({ ...fs, writeFileSync(path, data, options) {
        write(path, String(data).slice(0, 3), options);
        process.exit(73);
      }}));
      const store = await import(${JSON.stringify(moduleUrl)});
      if (${JSON.stringify(operation)} === 'save') store.saveStyleGuide(${JSON.stringify(dir)}, 'newsletter', 'Use a bright coral border.');
      else store.confirmStyleGuide(${JSON.stringify(dir)}, 'newsletter', ${JSON.stringify(hash)}, 'member-1');
    `], { encoding: 'utf8' });
    const interruptedSave = crash('save');
    expect({ status: interruptedSave.status, stderr: interruptedSave.stderr }).toEqual({ status: 73, stderr: '' });
    const hash = saveStyleGuide(dir, 'newsletter', 'Use a bright coral border.');
    expect(hash).toBe('960f96df247cad89f693cf20c1fd602449f4b060ddc263b3a0ea86a9a5da3fec');
    expect(crash('confirm', hash).status).toBe(73);
    expect(confirmedStyleGuide(dir, 'newsletter', hash)).toBeNull();
    confirmStyleGuide(dir, 'newsletter', hash, 'member-1');
    expect(confirmedStyleGuide(dir, 'newsletter', hash)).toBe('Use a bright coral border.');
  });
  test('separate processes can save and confirm the same guide together', async () => {
    const dir = root();
    const moduleUrl = new URL('./style-guide-store.ts', import.meta.url).href;
    const script = `const store = await import(${JSON.stringify(moduleUrl)});
      const hash = store.saveStyleGuide(${JSON.stringify(dir)}, 'newsletter', 'Use a bright coral border.');
      store.confirmStyleGuide(${JSON.stringify(dir)}, 'newsletter', hash, 'member-1');`;
    const workers = Array.from({ length: 8 }, () => Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' }));
    const statuses = await Promise.all(workers.map(worker => worker.exited));
    const errors = await Promise.all(workers.map(worker => new Response(worker.stderr).text()));
    expect({ statuses, errors }).toEqual({ statuses: [0, 0, 0, 0, 0, 0, 0, 0], errors: ['', '', '', '', '', '', '', ''] });
    expect(confirmedStyleGuide(dir, 'newsletter', '960f96df247cad89f693cf20c1fd602449f4b060ddc263b3a0ea86a9a5da3fec')).toBe('Use a bright coral border.');
  });
  test('confirmation applies only to the exact use and version', () => {
    const dir = root();
    const one = saveStyleGuide(dir, 'newsletter', 'Use a bright coral border.');
    expect(one).toBe('960f96df247cad89f693cf20c1fd602449f4b060ddc263b3a0ea86a9a5da3fec');
    expect(confirmedStyleGuide(dir, 'newsletter', one)).toBeNull();
    writeFileSync(join(dir, '.elanous', 'design', 'style-guides', `newsletter.${one}.confirmed`), 'confirmed\n');
    expect(confirmedStyleGuide(dir, 'newsletter', one)).toBeNull();
    expect(() => confirmStyleGuide(dir, 'newsletter', one, '')).toThrow('Member connection required');
    confirmStyleGuide(dir, 'newsletter', one, 'member-1');
    confirmStyleGuide(dir, 'newsletter', one, 'member-1');
    expect(confirmedStyleGuide(dir, 'newsletter', one)).toBe('Use a bright coral border.');
    const two = saveStyleGuide(dir, 'newsletter', 'Use a purple border.');
    expect(confirmedStyleGuide(dir, 'newsletter', two)).toBeNull();
    expect(() => confirmedStyleGuide(dir, 'other', one)).toThrow();
    expect(() => confirmedStyleGuide(root(), 'newsletter', one)).toThrow();
  });
  test('fails closed on empty, oversized, missing and corrupted guides', () => {
    const dir = root();
    expect(() => saveStyleGuide(dir, 'newsletter', '')).toThrow();
    expect(() => saveStyleGuide(dir, '../elsewhere', 'safe')).toThrow();
    expect(() => saveStyleGuide(dir, 'newsletter', 'a'.repeat(16001))).toThrow();
    const hash = saveStyleGuide(dir, 'newsletter', 'safe');
    expect(() => confirmStyleGuide(dir, 'newsletter', 'a'.repeat(64), 'member-1')).toThrow();
    confirmStyleGuide(dir, 'newsletter', hash, 'member-1');
    writeFileSync(join(dir, '.elanous', 'design', 'style-guides', `newsletter.${hash}.txt`), 'changed');
    expect(() => confirmedStyleGuide(dir, 'newsletter', hash)).toThrow();
  });
});
