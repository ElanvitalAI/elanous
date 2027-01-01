import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { cases, officeScene, officeSceneId, officeFixture } from './win-virtual-office-clones.js';
for (const scenario of cases) test(`Windows office CLI: ${scenario}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-office-'));
  try { const result = await officeScene(root, scenario); expect(result, result.error).toMatchObject({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('Windows office pack: both engines consume pinned expectations', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-office-pack-'));
  try {
    for (const scenario of cases) {
      const out = await runSimWorldPackInProcess({ world: 'supervisors',
        packRoot: join(import.meta.dir, '../../worlds'), only: officeSceneId(scenario),
        seed: 1, engine: 'both', expectBaseFile: null,
        expectFile: join(import.meta.dir, '../../worlds/expect/supervisors/win-virtual-office-clones.json'),
        runDir: join(root, scenario) });
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 360_000);

import { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { liveOfficeDeps } from '../../../land-graph/win-office.js';
test('CLI protects foreign, replaced and base VMs; malformed census stays pending; status fails unknown', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-office-safety-')), f = officeFixture(root, 'happy');
  const invoke = async (action: string) => {
    const p = new Command().exitOverride(); registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
  };
  try {
    await invoke('up');
    const j = JSON.parse(readFileSync(f.journal, 'utf8')), name = j.members[0].name;
    f.ids.set(name, randomUUID()); // same name, different VM: never delete the replacement
    const original = f.d.run;
    f.d.run = args => args[0] === 'list' ? { status: 0, stdout: '[{}]' } : original(args, f.d.policy.timeout_ms);
    await invoke('down'); expect(process.exitCode).toBe(1);
    expect(JSON.parse(readFileSync(f.journal, 'utf8')).members.every((m: { error?: string }) => !!m.error)).toBe(true);
    const statusJournal = JSON.parse(readFileSync(f.journal, 'utf8'));
    for (const m of statusJournal.members) delete m.error;
    writeFileSync(f.journal, JSON.stringify(statusJournal));
    f.d.run = () => ({ status: null, stdout: '', timedOut: true });
    process.exitCode = 0; await invoke('status'); expect(process.exitCode).toBe(1);
    f.d.run = original; process.exitCode = 0; await invoke('down');
    expect(f.vms.has(name)).toBe(true); expect(f.vms.size).toBe(3);
    const deletes = f.calls.filter(a => a[0] === 'delete').length;
    j.members = [{ name: 'sim-base', phase: 'prepared', uuid: f.ids.get('sim-base') }];
    writeFileSync(f.journal, JSON.stringify(j));
    await expect(invoke('down')).rejects.toThrow('Invalid office member');
    expect(f.calls.filter(a => a[0] === 'delete')).toHaveLength(deletes);
    await expect(liveOfficeDeps('sim-carrier')).rejects.toThrow('HTTPS/Kerberos');
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});

test('Windows office cleanup keeps a replaced VM pending', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-office-replaced-')), f = officeFixture(root, 'happy');
  const invoke = async (action: string) => {
    const p = new Command().exitOverride(); registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
  };
  try {
    await invoke('up');
    const journal = JSON.parse(readFileSync(f.journal, 'utf8')), name = journal.members[0].name;
    f.ids.set(name, randomUUID());
    process.exitCode = 0;
    await invoke('down');
    const pending = JSON.parse(readFileSync(f.journal, 'utf8')).members.find((m: { name: string }) => m.name === name);
    expect(process.exitCode).toBe(1);
    expect(f.vms.has(name)).toBe(true);
    expect(pending).toMatchObject({ phase: 'prepared', error: 'Error: needs-human: clone identity changed' });
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});
