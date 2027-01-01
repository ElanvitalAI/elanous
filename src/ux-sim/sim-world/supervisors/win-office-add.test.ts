import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from './win-virtual-office-clones.js';

test('office registers one add command alongside the other member commands', () => {
  const program = new Command();
  registerWinOfficeCommands(program);
  const win = program.commands.find(command => command.name() === 'win')!;
  const office = win.commands.find(command => command.name() === 'office')!;
  expect(office.commands.map(command => command.name()).sort()).toEqual(['add', 'down', 'remove', 'replace', 'reset', 'run', 'status', 'up']);
});

test('legacy journal without provenance accepts add through CLI and stays unknown', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-legacy-'));
  const f = officeFixture(root, 'happy');
  const invoke = async (action: string) => {
    const p = new Command().exitOverride();
    registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
  };
  try {
    await invoke('up');
    const legacy = JSON.parse(readFileSync(f.journal, 'utf8'));
    delete legacy.baseProvenance;
    writeFileSync(f.journal, JSON.stringify(legacy));
    await invoke('add');
    const after = JSON.parse(readFileSync(f.journal, 'utf8'));
    expect(after.members.filter((m: { phase: string }) => m.phase === 'prepared')).toHaveLength(4);
    expect(after.baseProvenance).toBeUndefined();
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});

test('add prepares one PC without calling the existing PCs and respects the cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-add-'));
  const f = officeFixture(root, 'happy');
  const invoke = async (action: string) => {
    const p = new Command().exitOverride();
    registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
  };
  try {
    await invoke('up');
    const before = JSON.parse(readFileSync(f.journal, 'utf8'));
    const protectedIds = before.members.flatMap((m: { name: string; uuid: string }) => [m.name, m.uuid]);
    f.calls.length = 0;
    await invoke('add');
    const after = JSON.parse(readFileSync(f.journal, 'utf8'));
    expect(after.members.filter((m: { phase: string }) => m.phase === 'prepared')).toHaveLength(4);
    expect(f.calls.filter(args => args.some(arg => protectedIds.includes(arg)))).toEqual([]);
    await invoke('add');
    expect(JSON.parse(readFileSync(f.journal, 'utf8')).readyCount).toBe(5);
    f.calls.length = 0;
    await expect(invoke('add')).rejects.toThrow('Member count outside office policy');
    expect(f.calls).toEqual([]);
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});

test('add refuses unknown or insufficient free memory without touching the carrier', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-add-ram-'));
  const f = officeFixture(root, 'happy');
  const invoke = async (action: string) => {
    const p = new Command().exitOverride();
    registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
  };
  try {
    await invoke('up');
    f.calls.length = 0;
    for (const free of [0, NaN, f.d.policy.per_vm_gb - 0.01]) {
      f.d.freeGb = () => free;
      await expect(invoke('add')).rejects.toThrow('Insufficient or unknown carrier free RAM');
      expect(f.calls).toEqual([]);
      expect(JSON.parse(readFileSync(f.journal, 'utf8')).readyCount).toBe(3);
    }
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});

test('concurrent adds serialize on the carrier', async () => {
  await checkConcurrentAdds();
});

test('concurrent adds both succeed without overlapping carrier work', async () => {
  await checkConcurrentAdds();
});

async function checkConcurrentAdds() {
  const root = mkdtempSync(join(tmpdir(), 'office-add-lock-'));
  const f = officeFixture(root, 'happy');
  const invoke = async (action: string) => {
    const p = new Command().exitOverride();
    registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
  };
  try {
    await invoke('up');
    let release!: () => void, entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const prepare = f.d.prepare;
    f.d.prepare = async name => { entered(); await gate; await prepare(name); };
    const first = invoke('add');
    await ready;
    const second = invoke('add');
    // Let the second add encounter the held lock before inspecting the journal.
    await Bun.sleep(200);
    expect(JSON.parse(readFileSync(f.journal, 'utf8')).readyCount).toBe(3);
    release();
    await Promise.all([first, second]);
    expect(JSON.parse(readFileSync(f.journal, 'utf8')).readyCount).toBe(5);
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
}

test('two CLI processes add without overlapping carrier work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-add-processes-'));
  const preload = join(root, 'preload.ts');
  const entered = join(root, 'entered');
  const release = join(root, 'release');
  writeFileSync(preload, `import { Command } from 'commander';\nimport { existsSync, writeFileSync } from 'node:fs';\nimport { officeFixture } from ${JSON.stringify(import.meta.resolve('./win-virtual-office-clones.js'))};\nimport { registerWinOfficeCommands } from ${JSON.stringify(import.meta.resolve('../../../cli/win-office-cli.js'))};\nconst p = new Command().exitOverride();\nconst f = officeFixture(${JSON.stringify(root)}, 'happy');\nif (process.env.HOLD_ADD) { const prepare = f.d.prepare; f.d.prepare = async name => { writeFileSync(${JSON.stringify(entered)}, ''); for (let i = 0; i < 500 && !existsSync(${JSON.stringify(release)}); i++) await Bun.sleep(10); await prepare(name); }; }\nregisterWinOfficeCommands(p, async () => f.d);\nawait p.parseAsync(process.argv.slice(2), { from: 'user' });\n`);
  const args = (action: string) => [process.execPath, preload, 'win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])];
  const env = { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined };
  let first: ReturnType<typeof Bun.spawn> | undefined;
  try {
    expect(Bun.spawnSync({ cmd: args('up'), env, stdout: 'pipe', stderr: 'pipe' }).exitCode).toBe(0);
    first = Bun.spawn({ cmd: args('add'), env: { ...env, HOLD_ADD: '1' }, stdout: 'pipe', stderr: 'pipe' });
    for (let i = 0; i < 500 && !existsSync(entered); i++) await Bun.sleep(10);
    expect(existsSync(entered)).toBe(true);
    const second = Bun.spawn({ cmd: args('add'), env, stdout: 'pipe', stderr: 'pipe' });
    // Allow the second process to reach the held carrier lock before checking it is waiting.
    await Bun.sleep(300);
    expect(second.exitCode).toBeNull();
    writeFileSync(release, '');
    expect(await first.exited).toBe(0);
    expect(await second.exited).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'sim-carrier.json'), 'utf8')).readyCount).toBe(5);
  } finally {
    writeFileSync(release, '');
    if (first) await first.exited;
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test.each(['before-work', 'after-work', 'after-record'])('add interrupted at %s keeps existing PCs safe', crash => {
  const root = mkdtempSync(join(tmpdir(), 'office-add-restart-'));
  const journal = join(root, 'sim-carrier.json');
  const preload = join(root, 'preload.ts');
  writeFileSync(preload, `import { Command } from 'commander';\nimport { appendFileSync } from 'node:fs';\nimport { officeFixture } from ${JSON.stringify(import.meta.resolve('./win-virtual-office-clones.js'))};\nimport { registerWinOfficeCommands } from ${JSON.stringify(import.meta.resolve('../../../cli/win-office-cli.js'))};\nconst p = new Command().exitOverride();\nconst f = officeFixture(${JSON.stringify(root)}, 'happy', process.env.OFFICE_CUT);\nconst run = f.d.run;\nf.d.run = args => { appendFileSync(${JSON.stringify(join(root, 'calls.jsonl'))}, JSON.stringify(args) + '\\n'); return run(args); };\nregisterWinOfficeCommands(p, async () => f.d);\nawait p.parseAsync(process.argv.slice(2), { from: 'user' });\n`);
  const invoke = (action: string, cut = '') => Bun.spawnSync({
    cmd: [process.execPath, preload, 'win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])],
    env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, OFFICE_CUT: cut }, stdout: 'pipe', stderr: 'pipe',
  });
  try {
    const up = invoke('up');
    expect(new TextDecoder().decode(up.stderr)).toBe('');
    expect(up.exitCode).toBe(0);
    const originalMembers = JSON.parse(readFileSync(journal, 'utf8')).members;
    const original = originalMembers.map((m: { uuid: string }) => m.uuid);
    const protectedIds = originalMembers.flatMap((m: { uuid: string; name: string }) => [m.uuid, m.name]);
    writeFileSync(join(root, 'calls.jsonl'), '');
    expect(invoke('add', crash).exitCode).not.toBe(0);
    rmSync(join(root, 'lock'), { recursive: true, force: true }); // Simulate expiry of the fake carrier lock.
    const retry = invoke('add');
    if (crash === 'after-work') {
      expect(retry.exitCode).not.toBe(0);
      expect(new TextDecoder().decode(retry.stderr)).toContain('Interrupted add cleanup pending');
    } else {
      expect(new TextDecoder().decode(retry.stderr)).toBe('');
      expect(retry.exitCode).toBe(0);
    }
    const after = JSON.parse(readFileSync(journal, 'utf8'));
    expect(after.readyCount).toBe(crash === 'after-work' ? 3 : 4);
    if (crash === 'after-work') expect(after.members.some((m: { adding?: boolean; error?: string }) => m.adding && m.error)).toBe(true);
    expect(after.members.filter((m: { phase: string; uuid: string }) => m.phase === 'prepared' && original.includes(m.uuid))).toHaveLength(3);
    const calls: string[][] = readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(calls.filter(args => args.some(arg => protectedIds.includes(arg)))).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failed add does not clean up existing PCs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-add-fail-'));
  const f = officeFixture(root, 'happy');
  const invoke = async (action: string) => {
    const p = new Command().exitOverride();
    registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
  };
  try {
    await invoke('up');
    const before = JSON.parse(readFileSync(f.journal, 'utf8'));
    const protectedIds = before.members.flatMap((m: { name: string; uuid: string }) => [m.name, m.uuid]);
    f.calls.length = 0;
    f.d.prepare = async () => { throw Error('synthetic preparation failure'); };
    await expect(invoke('add')).rejects.toThrow('Guest preparation failed');
    const after = JSON.parse(readFileSync(f.journal, 'utf8'));
    expect(after.members.filter((m: { phase: string }) => m.phase === 'prepared')).toHaveLength(3);
    expect(f.calls.filter(args => args.some(arg => protectedIds.includes(arg)))).toEqual([]);
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});

test('add stops waiting at the lock deadline and preserves non-busy errors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-add-deadline-'));
  const f = officeFixture(root, 'happy');
  f.d.policy.timeout_ms = 30;
  const invoke = async () => {
    const p = new Command().exitOverride();
    registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', 'add', '--carrier', 'sim-carrier'], { from: 'user' });
  };
  try {
    f.d.lock = () => { throw Error('vm-busy'); };
    await expect(invoke()).rejects.toThrow('vm-busy');
    f.d.lock = () => { throw Error('prl-lock-unreadable'); };
    await expect(invoke()).rejects.toThrow('prl-lock-unreadable');
    expect(f.calls).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
