import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { livePoolGatePorts, podPoolGateLever, undoPoolGate, type PoolGatePorts } from '../../../kit/elan-organ/guardian-pod-pool-gate.js';
import { casUserConfigPath } from '../../../user-config/cas.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fixture = parse(await Bun.file(join(import.meta.dir, '../../worlds/packs/supervisors/GUARDIAN-POD-POOL-AUTO-RESTORE.yaml')).text()).fixtures as { initial: string; down: string; partial: string };

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const check = (ok: boolean, reason: string) => { if (!ok) throw new Error(reason); };
  const makeWorld = (name: string) => {
    const root = join(ctx.universeRoot, name), path = join(root, 'config.json');
    mkdirSync(root, { recursive: true });
    writeFileSync(path, JSON.stringify({ harness: { podPool: fixture.initial } }));
    const read = () => livePoolGatePorts(root, path).readSpec();
    const set = (next: string) => check(casUserConfigPath({ path, key: 'harness.podPool', expected: read(), next }).ok, 'operator write failed');
    const tick = (red: string[], unknown: string[] = [], inject?: (ports: PoolGatePorts) => void) => {
      const ports = livePoolGatePorts(root, path);
      ports.card = () => true;
      ports.probe = (host, spec) => host && unknown.includes(host) ? null : {
        name: host ?? 'local', spec, registryOk: !host || !red.includes(host), imageTagPresent: true, credCall: 'ok',
      };
      inject?.(ports);
      const lever = podPoolGateLever(ports, new Date());
      lever.snapshot();
      return lever.pull({ record: () => true });
    };
    return { root, path, read, set, tick };
  };
  try {
    const w = makeWorld('interrupted-after');
    let interrupted = false;
    try { w.tick(['alpha', 'beta'], [], p => { const cas = p.casSpec; p.casSpec = (...args) => { check(cas(...args).wrote, 'exclusion commit failed'); throw new Error('interrupted'); }; }); } catch (e) { interrupted = e instanceof Error && e.message === 'interrupted'; }
    check(interrupted && w.read() === fixture.down, 'interruption after commit');
    check(w.tick([], ['beta']).ok && w.read() === fixture.partial, 'partial green restore');
    check(w.tick([]).ok && w.read() === fixture.initial, 'green restores owned caps but not operator zero');
    const before = makeWorld('interrupted-before');
    interrupted = false;
    try { before.tick(['alpha', 'beta'], [], p => { p.casSpec = () => { throw new Error('interrupted'); }; }); } catch (e) { interrupted = e instanceof Error && e.message === 'interrupted'; }
    check(interrupted, 'interruption before commit');
    before.set(fixture.down);
    check(!before.tick([]).ok && before.read() === fixture.down, 'uncommitted caps must not restore operator zeros');
    const race = makeWorld('race');
    check(race.tick(['alpha', 'beta']).ok, 'race setup exclusion');
    const ports = livePoolGatePorts(race.root, race.path);
    const id = ports.ownership!(fixture.down).row!.id;
    const result = race.tick([], [], p => { const cas = p.casSpec; p.casSpec = (...args) => { race.set(fixture.down); return cas(...args); }; });
    check(result.why.includes('pool writer changed'), 'same-value concurrent writer must win');
    check(!undoPoolGate(ports, { before: fixture.initial, wrote: fixture.down, gateId: id }).ok, 'stale undo must fail');
    check(!race.tick([]).ok && race.read() === fixture.down, 'other writer zeros must remain');
    ctx.recorder.event('pool-auto-restore', { interruption: true, partial: true, race: true });
    return { ok: true };
  } catch (e) { return { ok: false, reason: e instanceof Error ? e.message : String(e), diff: 'The pool state did not satisfy the expected contract.' };  }
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'GUARDIAN-POD-POOL-AUTO-RESTORE', title: 'Restore only guardian-owned green pool members', run }];
