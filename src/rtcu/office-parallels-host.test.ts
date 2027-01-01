import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OfficeDeps } from '../land-graph/win-office.js';
import { preparedOfficeMembers } from './office-parallels-host.js';

const baseId = '10000000-0000-0000-0000-000000000000';
const ids = ['20000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000003'];

describe('prepared office membership', () => {
  test('returns only journal-owned prepared VMs and never queries the personal VM', () => {
    const root = mkdtempSync(join(tmpdir(), 'office-roster-'));
    const calls: string[] = [];
    try {
      writeFileSync(join(root, 'local.json'), JSON.stringify({ carrier: 'local', base: 'base', members: ids.map((uuid, i) => ({ name: `clone-${i}`, uuid, phase: 'prepared' })) }));
      const deps = { root, base: 'base', policy: { snapshot: 'ready' }, run: (args: string[]) => {
        const vm = args[2]!; calls.push(vm);
        return { status: 0, stdout: `ID: {${vm === 'base' ? baseId : vm}}\n`, timedOut: false };
      } } as unknown as OfficeDeps;
      expect(preparedOfficeMembers('local', deps).map(m => m.uuid)).toEqual(ids);
      expect(calls).toEqual(['base', ...ids]);
      expect(calls).not.toContain('personal-vm');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('rejects a journal containing the base VM before it can become work', () => {
    const root = mkdtempSync(join(tmpdir(), 'office-roster-'));
    try {
      writeFileSync(join(root, 'local.json'), JSON.stringify({ carrier: 'local', base: 'base', members: [{ name: 'base', uuid: baseId, phase: 'prepared' }] }));
      const deps = { root, base: 'base', policy: { snapshot: 'ready' }, run: () => ({ status: 0, stdout: `ID: {${baseId}}\n`, timedOut: false }) } as unknown as OfficeDeps;
      expect(() => preparedOfficeMembers('local', deps)).toThrow('Invalid prepared office member');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
