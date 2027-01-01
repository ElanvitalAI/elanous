import { join } from 'node:path';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runOffice } from '../../../land-graph/win-office.js';
import { officeFixture } from './win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-5AA80EF4727AF4F297E0B38E-PROOF',
  title: 'Interrupted office add preserves existing PCs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'office');
    const f = officeFixture(root, 'happy');
    const before = await runOffice('up', 'sim-carrier', 3, f.d);
    const ids = before.members.flatMap(m => [m.name, m.uuid]);
    const original = before.members.map(m => ({ name: m.name, uuid: m.uuid }));
    const diskBefore = new Map<string, string>(JSON.parse(readFileSync(join(root, 'vms.json'), 'utf8')));
    const script = join(root, 'cut.ts');
    writeFileSync(script, `import { officeFixture } from ${JSON.stringify(import.meta.resolve('./win-virtual-office-clones.js'))};\nimport { runOffice } from ${JSON.stringify(import.meta.resolve('../../../land-graph/win-office.js'))};\nconst f = officeFixture(${JSON.stringify(root)}, 'happy', 'after-work');\nawait runOffice('add', 'sim-carrier', undefined, f.d);\n`);
    const cut = Bun.spawnSync({ cmd: [process.execPath, script], stdout: 'pipe', stderr: 'pipe' });
    if (cut.exitCode === 0) return simWorldFailure('add interrupted after clone', 'child succeeded');
    rmSync(join(root, 'lock'), { recursive: true, force: true });
    const restarted = officeFixture(root, 'happy');
    let error = '';
    try { await runOffice('add', 'sim-carrier', undefined, restarted.d); } catch (e) { error = String(e); }
    const after = JSON.parse(readFileSync(restarted.journal, 'utf8'));
    const diskAfter = new Map<string, string>(JSON.parse(readFileSync(join(root, 'vms.json'), 'utf8')));
    if (!error.includes('Interrupted add cleanup pending') || after.readyCount !== 3 || !after.members.some((m: { adding?: boolean; error?: string }) => m.adding && m.error))
      return simWorldFailure('interrupted add fails closed with three ready PCs', JSON.stringify({ error, after }));
    if (original.length !== 3 || original.some(m => !after.members.some((a: { name: string; uuid: string; phase: string }) => a.name === m.name && a.uuid === m.uuid && a.phase === 'prepared') || diskAfter.get(m.name) !== diskBefore.get(m.name)))
      return simWorldFailure('three original PCs remain intact', JSON.stringify(after));
    if (restarted.calls.some(args => args.some(arg => ids.includes(arg))) || diskAfter.get('sim-unrelated') !== 'unrelated')
      return simWorldFailure('existing and unrelated PCs untouched', JSON.stringify(restarted.calls));
    ctx.recorder.event('office.interrupted-add', { ready: 3, cleanupPending: true, unrelated: 'unrelated' });
    return { ok: true };
  },
}];
