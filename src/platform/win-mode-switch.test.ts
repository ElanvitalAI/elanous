import fs from 'node:fs';
import { productReader } from '../ux-sim/sim-world/product-files.js';
import { createSimWorldRecorder } from '../ux-sim/sim-world/recorder.js';
import { simWorldScenarios as generationScenarios } from '../ux-sim/sim-world/desktop/win-wsl-state-generation-bump.js';
import { runUpgrade, wslFixturePath } from '../ux-sim/sim-world/desktop/win-wsl-upgrade-path.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { adoptSeat, readSeats, seatsFile } from '../kit/compute-grant/client.js';
import { readUserConfig, writeUserConfig } from '../nexus/config/user-config.js';
import { createFileBackend, readSecretsFileRaw } from '../nexus/config/secrets/file-backend.js';
import { ProjectStore } from '../project/project-store.js';
import { existsSync, readdirSync, readFileSync, utimesSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/desktop/win-wsl-keep-native-ready.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';
import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { registerDoctorCommand } from '../cli/doctor-cli.js';
import { windowsModeRequest } from '../cli/doctor-onboarding.js';
import { parseSetupAction } from '../../apps/desktop/src/first-run-setup.js';
import { appendMessage, createSession, deleteSession, listSessions, loadSession } from '../session/index.js';

test('doctor registers --native and distinguishes a WSL switch from an onboarding probe', () => {
  const program = new Command();
  registerDoctorCommand(program);
  const flags = program.commands.find(cmd => cmd.name() === 'doctor')?.options.map(o => o.long);
  expect(flags).toContain('--native');
  expect(flags).toContain('--continue-native');
  expect(flags).toContain('--wsl');
  expect(windowsModeRequest({ wsl: true })).toBe('wsl');
  expect(windowsModeRequest({ wsl: true, onboarding: true })).toBeUndefined();
  expect(windowsModeRequest({ wsl: true, native: true })).toBe('invalid');
});

test('the switch brings the conversations along and leaves the originals where they are', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'wsl-chats-'));
  try {
    await runUpgrade({ universeRoot } as SimWorldScenarioContext, undefined, async ({ execute, selectSide }) => {
      const native = createSession({ title: 'Windows chat' });
      appendMessage(native.id, { role: 'user', content: 'Windows words', ts: '2026-12-02T00:00:00Z' });
      selectSide('wsl');
      const local = createSession({ title: 'WSL chat' });
      appendMessage(local.id, { role: 'user', content: 'WSL words', ts: '2026-12-02T00:00:00Z' });
      selectSide('windows');
      expect(await execute('--wsl')).toBe(0);
      expect(loadSession(native.id)?.messages[0]?.content).toBe('Windows words');
      selectSide('wsl');
      expect(listSessions().map(meta => meta.id).sort()).toEqual([native.id, local.id].sort());
      expect(loadSession(native.id)?.messages[0]?.content).toBe('Windows words');
      expect(loadSession(local.id)?.messages[0]?.content).toBe('WSL words');
      selectSide('windows');
      expect(await execute('--native')).toBe(0);
      expect(loadSession(native.id)?.messages[0]?.content).toBe('Windows words');
      expect(loadSession(local.id)?.messages[0]?.content).toBe('WSL words');
      selectSide('wsl');
      expect(listSessions().map(meta => meta.id).sort()).toEqual([native.id, local.id].sort());
      expect(loadSession(local.id)?.messages[0]?.content).toBe('WSL words');
      selectSide('windows');
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('a second WSL switch doubles no conversation and brings no deleted one back', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'wsl-chat-again-'));
  try {
    await runUpgrade({ universeRoot } as SimWorldScenarioContext, undefined, async ({ execute, selectSide }) => {
      const words = () => listSessions().map(meta => loadSession(meta.id)?.messages.map(m => m.content)).sort();
      const native = createSession({ title: 'Windows chat' });
      appendMessage(native.id, { role: 'user', content: 'Windows words', ts: '2026-12-02T00:00:00Z' });
      expect(await execute('--wsl')).toBe(0);
      selectSide('wsl');
      const [kept, gone] = ['Kept', 'Deleted'].map(title => createSession({ title }));
      for (const chat of [kept!, gone!]) appendMessage(chat.id, { role: 'user', content: 'WSL words', ts: '2026-12-02T00:00:00Z' });
      selectSide('windows');
      expect(await execute('--native')).toBe(0);
      appendMessage(native.id, { role: 'user', content: 'More on Windows', ts: '2026-12-03T00:00:00Z' });
      selectSide('wsl');
      appendMessage(kept!.id, { role: 'user', content: 'More in WSL', ts: '2026-12-03T00:00:00Z' });
      deleteSession(gone!.id);
      selectSide('windows');
      expect(await execute('--wsl', true)).toBe(0);
      expect(words()).toEqual([['WSL words'], ['WSL words'], ['Windows words', 'More on Windows']]);
      selectSide('wsl');
      expect(words()).toEqual([['WSL words', 'More in WSL'], ['Windows words', 'More on Windows']]);
      selectSide('windows');
      expect(await execute('--native')).toBe(0);
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('Settings accepts the return action', () => {
  expect(parseSetupAction('elanous-setup://wsl?op=native')).toEqual({ action: 'wsl', op: 'native' });
});

for (const flag of ['--native', '--wsl']) {
  test(`doctor ${flag} previews before confirmation and stops on refusal`, async () => {
    const events: string[] = [];
    const program = new Command();
    registerDoctorCommand(program, {
      platform: 'win32', env: { ...process.env, ELANOUS_LANG: 'en' },
      out: { log: (line: string) => { events.push(line); } },
      confirmWindowsMode: async question => { events.push(question); return false; },
      setExitCode: code => { events.push(String(code)); },
    });
    await program.parseAsync(['doctor', flag], { from: 'user' });
    expect(events[0]).toMatch(flag === '--wsl' ? /settings, seats, vault and projects/ : /chats you had in Ubuntu come along, and the originals stay there/);
    if (flag === '--wsl') expect(events[0]).toContain('WSL values will be updated to match Windows.');
    expect(events.slice(1)).toEqual(['Continue? [y/N] ', 'Switch cancelled. Use --yes to confirm non-interactively.', '1']);
  });
}

test('WSL keeps four native tools, PATH, configuration and Codex bytes and returns without install or elevation', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'keep-native-'));
  const receipts: unknown[] = [];
  try {
    const scene = simWorldScenarios[0]!;
    const recorder = { ...createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: scene.id, engine: 'legacy', seed: 1 }),
      event(_name: string, data: unknown) { receipts.push(data); } };
    expect(await scene.run({ world: 'desktop', scenarioId: scene.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('unexpected device'); }, recorder,
      readProduct: productReader(join(import.meta.dir, '../..'), recorder, new Set()) })).toEqual({ ok: true });
    expect(receipts).toEqual([{ status: 'ok', mode: 'native', launches: 0 }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

for (const conflict of [true, false]) {
  test(conflict ? 're-upgrade refreshes matching WSL records and archives a changed secret'
    : 're-upgrade preserves WSL-only records', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'wsl-repeat-'));
    try {
      await runUpgrade({ universeRoot } as SimWorldScenarioContext, undefined, async ({ execute, selectSide, lines }) => {
        const other = crypto.randomUUID();
        if (conflict) {
          // Without a saved marker the same collision must still block the first transfer.
          selectSide('wsl');
          await createFileBackend().set('EXA_API_KEY', other);
          selectSide('windows');
          expect(await execute('--wsl')).toBe(1);
          selectSide('wsl');
          expect(readSecretsFileRaw().secrets.EXA_API_KEY === other).toBe(true);
          await createFileBackend().delete('EXA_API_KEY');
          selectSide('windows');
        }
        expect(await execute('--wsl')).toBe(0);
        expect(await execute('--native')).toBe(0);
        selectSide('wsl');
        const path = seatsFile(getElanousConfigDir());
        const seat = readSeats(path)[0]!;
        const store = new ProjectStore();
        const project = store.list()[0]!;
        const original = readSecretsFileRaw().secrets.EXA_API_KEY;
        if (conflict) {
          writeUserConfig({ version: 1, global: { tools: 'none' }, tabs: {} });
          await adoptSeat({ ...seat, seat: 'old' }, path);
          writeFileSync(join(store.dir, project.id + '.yaml'), JSON.stringify({ ...project, name: 'old' }));
          await createFileBackend().set('EXA_API_KEY', other);
        } else {
          writeUserConfig({ version: 1, global: {}, tabs: { local: {} } });
          await adoptSeat({ ...seat, grant: 'local', seat: 'local' }, path);
          store.create({ name: 'local' });
          await createFileBackend().set('LOCAL_ONLY', other);
        }
        selectSide('windows');
        expect(await execute('--wsl')).toBe(0);
        selectSide('wsl');
        const vault = readSecretsFileRaw().secrets;
        expect(vault.EXA_API_KEY === original).toBe(true);
        expect(readUserConfig().global.tools).toBe('readonly');
        expect(readSeats(path).find(s => s.grant === 'grant_lab')?.seat).toBe('seat-A');
        expect(store.get(project.id)?.name).toBe('연습');
        if (conflict) {
          const backup = Object.keys(vault).find(id => /^EXA_API_KEY\.wsl-prev-\d{8}T\d{6}Z$/.test(id));
          expect(!!backup && vault[backup] === other).toBe(true);
        } else {
          expect(readUserConfig().tabs.local).toEqual({});
          expect(readSeats(path).some(s => s.grant === 'local')).toBe(true);
          expect(store.list().some(p => p.name === 'local')).toBe(true);
          expect(vault.LOCAL_ONLY === other).toBe(true);
        }
        expect(lines.every(line => !line.includes(other))).toBe(true);
        selectSide('windows');
        expect(await execute('--native')).toBe(0);
      });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}

for (const scenario of ['decline', 'yes', 'windows', 'equal', 'generation', 'generation-decline', 'accept', 'backup-failure'] as const) {
  test(`repeat WSL upgrade protects newer state · ${scenario}`, async () => {
    const generations = scenario.startsWith('generation');
    const refuse = scenario === 'decline' || scenario === 'generation-decline';
    const universeRoot = mkdtempSync(join(tmpdir(), 'wsl-generation-'));
    try {
      await runUpgrade({ universeRoot } as SimWorldScenarioContext, undefined, async ({ execute, selectSide, lines, events, mode }) => {
        expect(await execute('--wsl')).toBe(0);
        expect(await execute('--native')).toBe(0);
        selectSide('wsl');
        const root = getElanousConfigDir();
        const store = new ProjectStore();
        const project = store.list()[0]!;
        const file = join(store.dir, project.id + '.yaml');
        const seat = readSeats(seatsFile(root))[0]!;
        await adoptSeat({ ...seat, seat: 'previous' }, seatsFile(root));
        writeFileSync(file, JSON.stringify({ ...project, name: 'previous' }));
        // Seed historical snapshots directly. Product writes always advance the disk generation.
        const baseline = Number(readUserConfig().stateGeneration);
        writeFileSync(join(root, 'config.json'), JSON.stringify({
          ...(generations ? { stateGeneration: refuse ? baseline + 1 : baseline - 1 } : {}),
          version: 1, global: { tools: 'none' }, tabs: {},
        }));
        const future = new Date('2035-01-01T00:00:00Z');
        utimesSync(file, future, future);
        const backups = join(root, 'backups');
        const snapshot = () => [file, seatsFile(root), join(root, 'config.json'), join(root, 'secrets.json')].map(f => readFileSync(f));
        if (scenario === 'backup-failure') writeFileSync(backups, 'blocked');
        const before = snapshot();
        selectSide('windows');
        if (scenario === 'windows' || scenario === 'equal' || scenario === 'generation-decline') {
          const time = scenario === 'equal' ? future : new Date('2036-01-01T00:00:00Z');
          utimesSync(join(getElanousConfigDir(), 'config.json'), time, time);
        }
        events.length = 0;
        const questions: string[] = [];
        const code = await execute('--wsl', scenario === 'yes' || scenario === 'backup-failure' ? true : q => { questions.push(q); return scenario === 'accept' || questions.length === 1; });
        if (scenario === 'backup-failure') {
          expect(code).toBe(1);
          expect(mode()).toBe('native');
          expect(snapshot().every((bytes, i) => bytes.equals(before[i]!))).toBe(true);
          return;
        }
        if (refuse) {
          expect(code).toBe(1);
          expect(questions[1]).toMatch(/WSL.*newer.*y\/N/);
          expect(lines.at(-1)).toContain('cancelled');
          expect(events).toEqual([]);
          expect(mode()).toBe('native');
          expect(snapshot().every((bytes, i) => bytes.equals(before[i]!))).toBe(true);
          expect(existsSync(backups)).toBe(false);
          return;
        }
        expect(code).toBe(0);
        expect(questions.length).toBe(scenario === 'yes' ? 0 : scenario === 'accept' ? 2 : 1);
        const names = readdirSync(backups);
        expect(names).toHaveLength(1);
        expect(names[0]).toMatch(/^wsl-prev-\d{8}T\d{6}Z$/);
        const saved = join(backups, names[0]!);
        const windowsBackup = win32.join('C:\\fixture', 'backups', names[0]!);
        expect(win32.basename(windowsBackup)).not.toMatch(/[<>:"/\\|?*]/);
        expect(win32.basename(windowsBackup)).toBe(names[0]!);
        expect(wslFixturePath(windowsBackup)).toBe('/mnt/c/fixture/backups/' + names[0]);
        expect(lines.at(-1)).toContain(wslFixturePath(saved));
        expect(readSeats(seatsFile(saved)).find(s => s.grant === 'grant_lab')?.seat).toBe('previous');
        expect(JSON.parse(readFileSync(join(saved, 'config.json'), 'utf8')).global.tools).toBe('none');
        expect(JSON.parse(readFileSync(join(saved, file.slice(root.length)), 'utf8')).name).toBe('previous');
        selectSide('wsl');
        expect(store.get(project.id)?.name).toBe('연습');
        expect(readUserConfig().global.tools).toBe('readonly');
        expect(readSeats(seatsFile(root)).find(s => s.grant === 'grant_lab')?.seat).toBe('seat-A');
        selectSide('windows');
        expect(await execute('--native')).toBe(0);
      }, generations ? 2 : undefined);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}

for (const reason of ['state-read', 'presence-unknown', 'kit-failed:user', 'native-mismatch'] as const) {
  test(`doctor --json reports only a fixed failure code · ${reason}`, async () => {
    const output: string[] = [];
    const program = new Command();
    registerDoctorCommand(program, {
      platform: 'win32', home: tmpdir(), env: { ELANOUS_LANG: 'en' },
      queryWslService: async () => reason === 'presence-unknown' ? null : 0,
      windowsHost: {
        upgradePending() {
          if (reason === 'state-read') throw new Error('private fixture');
          return false;
        },
        mode: () => 'native',
        runKit: async () => ({ ok: reason === 'native-mismatch', native: true, detail: 'private fixture' }),
      } as unknown as import('../../apps/desktop/src/first-run-win-native.js').WindowsFallbackHost,
      out: { log: (line: string) => { output.push(line); } }, setExitCode: () => {},
    });
    await program.parseAsync(['doctor', '--wsl', '--yes', '--json'], { from: 'user' });
    expect(output).toHaveLength(1);
    expect(JSON.parse(output[0]!)).toEqual({ ok: false, status: 'failed', reason });
  });
}

test('product writes advance stateGeneration across WSL re-upgrades', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'wsl-generation-'));
  try {
    expect(await generationScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('unreadable generation prevents publishing a seat or project into an isolated root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wsl-generation-'));
  try {
    const path = seatsFile(root);
    const store = new ProjectStore(root);
    const config = join(root, 'config.json');
    writeFileSync(config, '{');
    expect(() => store.create({ name: 'blocked' })).toThrow();
    await expect(adoptSeat({ grant: 'blocked', seat: 'blocked', relay: '', from: '', token: '', jobs: [],
      redeemedAt: '', until: '' }, path)).rejects.toThrow();
    expect(store.list()).toEqual([]);
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(config, 'utf8')).toBe('{');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const change of ['both sides', 'vault only', 'during transfer']) {
  test(`re-upgrade detects WSL changes · ${change}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'wsl-divergence-'));
    try {
      await runUpgrade({ universeRoot } as SimWorldScenarioContext, undefined, async ({ execute, selectSide }) => {
        const edit = () => writeUserConfig({ ...readUserConfig(), tabs: { local: {} } });
        let injected = false;
        const rename = fs.renameSync;
        const spy = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          rename(from, to);
          if (change === 'during transfer' && !injected && to === join(universeRoot, 'Linux', 'config.json')) {
            injected = true;
            queueMicrotask(edit);
          }
        });
        try { expect(await execute('--wsl')).toBe(0); } finally { spy.mockRestore(); }
        expect(await execute('--native')).toBe(0);
        const windowsConfig = join(getElanousConfigDir(), 'config.json');
        const original = readFileSync(windowsConfig);
        if (change === 'both sides') writeUserConfig({ ...readUserConfig(), tabs: { native: {} } });
        selectSide('wsl');
        if (change === 'both sides') edit();
        if (change === 'vault only') await createFileBackend().set('EXA_API_KEY', crypto.randomUUID());
        if (change === 'during transfer') expect(injected).toBe(true);
        selectSide('windows');
        const questions: string[] = [];
        const result = await execute('--wsl', q => { questions.push(q); return questions.length === 1; });
        if (change === 'both sides') writeFileSync(windowsConfig, original);
        expect(questions[1]).toMatch(/WSL.*newer/);
        expect(result).toBe(1);
      });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}

test('config rename failure restores the previous seat and removes the new project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wsl-rollback-'));
  const path = seatsFile(root);
  const seat = { grant: 'grant', seat: 'before', relay: '', from: '', token: '', jobs: [], redeemedAt: '', until: '' };
  const store = new ProjectStore(root);
  const rename = fs.renameSync;
  const config = join(root, 'config.json');
  try {
    await adoptSeat(seat, path);
    const before = readFileSync(config);
    const spy = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === config) throw new Error('config rename denied');
      rename(from, to);
    });
    try {
      await expect(adoptSeat({ ...seat, seat: 'after' }, path)).rejects.toThrow('config rename denied');
      expect(() => store.create({ name: 'failed' })).toThrow('config rename denied');
    } finally { spy.mockRestore(); }
    expect(store.list()).toEqual([]);
    expect(readSeats(path)).toEqual([seat]);
    expect(readFileSync(config)).toEqual(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
