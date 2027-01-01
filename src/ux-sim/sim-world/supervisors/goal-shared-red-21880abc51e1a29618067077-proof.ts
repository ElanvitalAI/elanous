import { strict as assert } from 'node:assert';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-21880ABC51E1A29618067077-PROOF',
  title: 'Interrupted add preserves existing PCs',
  async run(ctx) {
    const root = ctx.universeRoot;
    const script = join(root, 'office-child.ts');
    const callsPath = join(root, 'calls.jsonl');
    writeFileSync(script, `import { Command } from 'commander';\nimport { appendFileSync } from 'node:fs';\nimport { officeFixture } from ${JSON.stringify(import.meta.resolve('./win-virtual-office-clones.js'))};\nimport { registerWinOfficeCommands } from ${JSON.stringify(import.meta.resolve('../../../cli/win-office-cli.js'))};\nconst f = officeFixture(${JSON.stringify(root)}, 'happy', process.env.OFFICE_CUT);\nconst run = f.d.run;\nf.d.run = args => { appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args) + '\\n'); return run(args); };\nconst p = new Command().exitOverride();\nregisterWinOfficeCommands(p, async () => f.d);\nawait p.parseAsync(process.argv.slice(2), { from: 'user' });\n`);
    const invoke = (action: string, cut = '') => Bun.spawnSync({
      cmd: [process.execPath, script, 'win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])],
      env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, OFFICE_CUT: cut }, stdout: 'pipe', stderr: 'pipe',
    });
    assert.equal(invoke('up').exitCode, 0);
    const journal = join(root, 'sim-carrier.json');
    const before = JSON.parse(readFileSync(journal, 'utf8'));
    assert.equal(before.readyCount, 3);
    const vmsBefore: [string, string][] = JSON.parse(readFileSync(join(root, 'vms.json'), 'utf8'));
    const idsBefore: [string, string][] = JSON.parse(readFileSync(join(root, 'vms.json.ids'), 'utf8'));
    const protectedIds = before.members.flatMap((m: { name: string; uuid: string }) => [m.name, m.uuid]);
    writeFileSync(callsPath, '');
    const interrupted = invoke('add', 'before-work');
    assert.equal(interrupted.signalCode, 'SIGKILL');
    rmSync(join(root, 'lock'), { recursive: true, force: true }); // fake carrier's dead-owner lock expiry
    const retry = invoke('add');
    assert.equal(retry.exitCode, 0, new TextDecoder().decode(retry.stderr));
    const after = JSON.parse(readFileSync(journal, 'utf8'));
    assert.equal(after.readyCount, 4);
    assert.deepEqual(after.members.filter((m: { uuid: string }) => protectedIds.includes(m.uuid)), before.members);
    const vmsAfter = new Map<string, string>(JSON.parse(readFileSync(join(root, 'vms.json'), 'utf8')));
    const idsAfter = new Map<string, string>(JSON.parse(readFileSync(join(root, 'vms.json.ids'), 'utf8')));
    for (const [name, state] of vmsBefore) assert.equal(vmsAfter.get(name), state);
    for (const [name, id] of idsBefore) assert.equal(idsAfter.get(name), id);
    assert.equal(vmsAfter.get('sim-unrelated'), 'unrelated');
    const calls: string[][] = readFileSync(callsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(calls.filter(args => args.some(arg => protectedIds.includes(arg))), []);
    ctx.recorder.event('office.add.interrupted', { interrupted: 'SIGKILL', readyBefore: 3, readyAfter: 4, protectedCalls: 0 });
    return { ok: true };
  },
}];
