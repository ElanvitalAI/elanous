import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-B2CB2E9262743C19B5B6A36D-PROOF',
  title: 'Concurrent office additions retain both members',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'office-concurrent');
    mkdirSync(root, { recursive: true });
    const script = join(root, 'cli.ts'), entered = join(root, 'entered'), release = join(root, 'release');
    writeFileSync(script, `import { Command } from ${JSON.stringify(import.meta.resolve('commander'))};
import { existsSync, writeFileSync } from 'node:fs';
import { officeFixture } from ${JSON.stringify(import.meta.resolve('./win-virtual-office-clones.js'))};
import { registerWinOfficeCommands } from ${JSON.stringify(import.meta.resolve('../../../cli/win-office-cli.js'))};
const f = officeFixture(${JSON.stringify(root)}, 'happy');
if (process.env.HOLD_ADD) { const prepare = f.d.prepare; f.d.prepare = async name => { writeFileSync(${JSON.stringify(entered)}, ''); for (let i = 0; i < 1000 && !existsSync(${JSON.stringify(release)}); i++) await Bun.sleep(10); await prepare(name); }; }
const p = new Command().exitOverride(); registerWinOfficeCommands(p, async () => f.d);
await p.parseAsync(process.argv.slice(2), { from: 'user' });`);
    const args = (action: string) => [process.execPath, script, 'win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])];
    const env = { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined };
    const up = Bun.spawnSync({ cmd: args('up'), env, stdout: 'ignore', stderr: 'pipe' });
    if (up.exitCode !== 0) return simWorldFailure(`office setup failed: ${new TextDecoder().decode(up.stderr)}`, 'office setup');
    const before = JSON.parse(readFileSync(join(root, 'sim-carrier.json'), 'utf8'));
    const first = Bun.spawn({ cmd: args('add'), env: { ...env, HOLD_ADD: '1' }, stdout: 'ignore', stderr: 'pipe' });
    let second: ReturnType<typeof Bun.spawn> | undefined;
    try {
      for (let i = 0; i < 1000 && !existsSync(entered) && first.exitCode === null; i++) await Bun.sleep(10);
      if (!existsSync(entered)) return simWorldFailure('first add did not enter', 'first add did not enter');
      second = Bun.spawn({ cmd: args('add'), env, stdout: 'ignore', stderr: 'pipe' });
      await Bun.sleep(500);
      const waited = second.exitCode === null;
      writeFileSync(release, '');
      const [a, b] = await Promise.all([first.exited, second.exited]);
      const after = JSON.parse(readFileSync(join(root, 'sim-carrier.json'), 'utf8'));
      const original = before.members.every((m: { name: string; uuid: string }) => after.members.some((n: { name: string; uuid: string; phase: string }) => n.name === m.name && n.uuid === m.uuid && n.phase === 'prepared'));
      const vms = JSON.parse(readFileSync(join(root, 'vms.json'), 'utf8'));
      const unrelated = vms.some((v: string[]) => v[0] === 'sim-unrelated' && v[1] === 'unrelated');
      ctx.recorder.event('concurrent-adds', { waited, a, b, count: after.readyCount, original, unrelated });
      if (!waited || a !== 0 || b !== 0 || after.readyCount !== 5 || after.members.length !== 5 || !original || !unrelated)
        return simWorldFailure(`concurrent adds failed: waited=${waited} exits=${a},${b} count=${after.readyCount} original=${original} unrelated=${unrelated}`, 'two additions and existing members retained');
      return { ok: true };
    } finally { writeFileSync(release, ''); await first.exited; if (second) await second.exited; }
  },
}];
