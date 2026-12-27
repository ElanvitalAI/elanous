// fleet/CHECKLIST-SET-KEEPS-THE-REASON: only the board/event is synthetic;
// commands travel through the installed bin entry, including its lazy routes.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawnElanousSync, elanousInvocation } from '../instance/spawn-elanous.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, setItems } from '../release-loop/checklist.js';
import { Command } from 'commander';
import { registerReleaseCommands } from './release-cli.js';
import { simWorldScenarios } from '../ux-sim/sim-world/fleet/CHECKLIST-SET-KEEPS-THE-REASON.js';

const version = '9.9.9';
const ids = ['REASON-A', 'REASON-B', 'REASON-C'];

test('fleet/CHECKLIST-SET-KEEPS-THE-REASON: take back three cells through shipped CLI', () => {
  const root = mkdtempSync(join(process.env.TMPDIR?.includes('/.elanous/') ? '/tmp' : tmpdir(), 'checklist-reason-'));
  const oldState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root);
  try {
    for (const id of ids) addItem(version, { id, title: `Synthetic ${id}` });
    setItems(version, ids, { status: 'red', evidence: 'existing evidence' }, 'fixture');
    const run = (...args: string[]) => {
      const result = spawnElanousSync(['--config-dir', root, 'release', 'checklist', ...args], {
        bin: resolve('bin/elanous.cjs'), stateDir: root, encoding: 'utf8', timeout: 60000,
        env: { ...process.env, HOME: root, XDG_DATA_HOME: join(root, 'share'), ELANOUS_NO_AUTO_DOCTOR: '1', NODE_ENV: 'test', ELANOUS_TRACK: 'TC' },
      });
      return { ...result, stdout: result.stdout?.toString() ?? '', stderr: result.stderr?.toString() ?? '' };
    };
    const reason = 'The proof needs another review';
    const result = run('set', ...ids, '--status', 'yellow', '--reason', reason, '--version', version);
    expect([result.status, result.stderr]).toEqual([0, '']);
    const after = listChecklist(version);
    for (const id of ids) {
      expect(after.items.find(item => item.id === id)?.evidence).toBe('existing evidence');
      const row = after.history.filter(row => row.id === id && row.field === 'status').at(-1);
      expect(row).toMatchObject({ from: 'red', to: 'yellow', reason, by: 'TC' });
      expect(row?.at).toBeTruthy();
      const history = run('history', id);
      expect(history.status).toBe(0);
      expect(history.stdout).toContain(reason);
      const json = run('history', id, '--json');
      expect(json.status).toBe(0);
      expect(JSON.parse(json.stdout).find((row: { field: string; reason?: string }) => row.field === 'status' && row.reason === reason)).toBeDefined();
    }
    const refused = run('set', ids[0]!, '--reason', reason, '--version', version);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toMatch(/갱신할|change/i);
    expect(listChecklist(version)).toEqual(after);
    const missing = run('set', ids[0]!, 'MISSING', ids[2]!, '--status', 'red', '--reason', reason, '--version', version);
    expect(missing.status).not.toBe(0);
    expect(listChecklist(version)).toEqual(after);
    const unchanged = run('set', ...ids, '--status', 'yellow', '--reason', reason, '--version', version);
    expect(unchanged.status).not.toBe(0);
    expect(unchanged.stderr).toContain('nothing would change');
    expect(listChecklist(version)).toEqual(after);
    const blank = run('set', ...ids, '--status', 'red', '--reason', ' ', '--version', version);
    expect(blank.status).not.toBe(0);
    expect(listChecklist(version)).toEqual(after);
  } finally {
    resetElanousConfigDir();
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

test('fleet scene runs through the shipped checklist CLI in an isolated root', async () => {
  const result = await simWorldScenarios[0]!.run({} as never);
  expect(result).toEqual({ ok: true });
}, 180000);

test('checklist CLI helper carries state-dir provenance', () => {
  const root = mkdtempSync(join(tmpdir(), 'checklist-reason-provenance-'));
  try {
    const invocation = elanousInvocation(['release', 'checklist'], { stateDir: root, env: { PATH: '/bin' } });
    expect(invocation.env.ELANOUS_STATE_DIR).toBe(root);
    expect(invocation.env.ELANOUS_STATE_DIR_SOURCE).toBeTruthy();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('full release registration also records the reason and refuses a reason alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'checklist-reason-full-'));
  setElanousConfigDir(root);
  try {
    addItem(version, { id: ids[0]!, title: 'Synthetic cell' });
    const run = async (...args: string[]) => {
      const cli = new Command().exitOverride();
      registerReleaseCommands(cli);
      await cli.parseAsync(['release', 'checklist', 'set', ...args, '--version', version], { from: 'user' });
    };
    await run(ids[0]!, '--status', 'red', '--reason', 'review');
    const after = listChecklist(version);
    expect(after.history.find(row => row.field === 'status')?.reason).toBe('review');
    await expect(run(ids[0]!, '--reason', 'review')).rejects.toThrow();
    expect(listChecklist(version)).toEqual(after);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
