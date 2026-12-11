// HOST-LAYOUT-YAML S1 — 함대 편제: the fleet's host paths come from ONE policy section (elan-workdir.yaml host_layout).
// Done-when: with a layout that has no pre-layout rows, the SHIPPED fleet-conductor.yaml and remote-universe.yaml resolve every
//   host path under the layout root (checkout · batch work dir · universe cache · universe state roots) — no other home top-level.
// Done-when: with the shipped layout, the same producers keep today's places (this cell moves nothing on a host).
// Done-when: edge — a producer ref whose sub-path escapes (`..`) is refused before any placement.
// Old code (literals in the producer YAMLs) is RED: the layout cannot move them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseFleetConductorPolicy } from '../../../kit/fleet-conductor/index.js';
import { parseRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { loadHostLayout, parseHostLayout, resolveHostRef } from '../../../worker/host-layout.js';
import type { SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '..', '..', '..', '..');
const readDoc = (name: string): unknown => parseYaml(readFileSync(join(REPO, 'graphs', 'policies', name), 'utf8'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LAYOUT-FLEET',
  title: 'Fleet host paths are decided by the host layout — one root, no home literals',
  async run(ctx) {
    const workdir = readDoc('elan-workdir.yaml') as { host_layout: Record<string, unknown> };
    const moved = parseHostLayout({ host_layout: { ...workdir.host_layout, root: '~/sim-elanous-root', current: {} } });
    if (!moved.layout) return { ok: false, diff: moved.errors.join('; '), reason: 'elan-workdir.yaml host_layout does not parse' };
    ctx.recorder.step('layout:moved');
    const fleet = parseFleetConductorPolicy(readDoc('fleet-conductor.yaml'), moved.layout).placement;
    const universe = parseRemoteUniversePolicy(readDoc('remote-universe.yaml'), moved.layout);
    const got = [fleet.remoteRepo, fleet.remoteWork, universe.repoDir, universe.cacheDir, universe.stateRootDir];
    ctx.recorder.event('host-layout.moved', { paths: got });
    const want = ['~/sim-elanous-root/repo', '~/sim-elanous-root/work/fleet', '~/sim-elanous-root/repo', '~/sim-elanous-root/repo/.universe-cache', '~/sim-elanous-root/universes'];
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      return { ok: false, diff: `want ${want.join(' · ')} · got ${got.join(' · ')}`, reason: 'fleet placement paths are still home literals in fleet-conductor.yaml / remote-universe.yaml — the host layout does not move them' };
    }
    ctx.recorder.step('layout:shipped');
    const shipped = loadHostLayout();
    const keep = parseFleetConductorPolicy(readDoc('fleet-conductor.yaml'), shipped).placement;
    const keepU = parseRemoteUniversePolicy(readDoc('remote-universe.yaml'), shipped);
    const kept = [keep.remoteRepo, keep.remoteWork, keepU.repoDir, keepU.cacheDir, keepU.stateRootDir];
    ctx.recorder.event('host-layout.shipped', { paths: kept });
    const today = ['~/fleet-repo', '~/fleet-work', '~/fleet-repo', '~/fleet-repo/.universe-cache', '~/.elanous-remote-universes'];
    if (JSON.stringify(kept) !== JSON.stringify(today)) return { ok: false, diff: `want ${today.join(' · ')} · got ${kept.join(' · ')}`, reason: 'the shipped layout moved a host path before HOST-LAYOUT-MIGRATE' };
    ctx.recorder.step('edge:escape');
    let refused = false;
    try { resolveHostRef({ host: 'repo', path: '../outside' }, 'sim.remote_repo', moved.layout); } catch { refused = true; }
    if (!refused) return { ok: false, diff: 'a ../ sub-path resolved', reason: 'a producer ref escaping the layout was not refused' };
    return { ok: true };
  },
}];
