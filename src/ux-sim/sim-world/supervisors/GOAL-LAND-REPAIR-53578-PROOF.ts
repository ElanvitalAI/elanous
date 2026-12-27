import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { resolveDupScenes } from '../pack-dup-resolve.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53578-PROOF',
  title: '#53578 duplicate registration is removed and landing requires a green same-head receipt',
  async run(ctx) {
    const id = 'RELEASE-DESKTOP-NOT-BEHIND-NOTES';
    const filename = 'release-desktop-not-behind-notes.yaml';
    const desktop = join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs/desktop', filename);
    const supervisors = join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs/supervisors/RELEASE-DESKTOP-NOT-BEHIND-NOTES.yaml');
    const expectDesktop = join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect/desktop/release-desktop-not-behind-notes.json');
    const expectSupervisors = join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect/supervisors/RELEASE-DESKTOP-NOT-BEHIND-NOTES.json');
    if (!existsSync(desktop) || !existsSync(expectDesktop) || existsSync(supervisors) || existsSync(expectSupervisors))
      return { ok: false, reason: 'desktop owner and expectation must exist without the duplicate supervisors registration', diff: JSON.stringify({ desktop: existsSync(desktop), expectDesktop: existsSync(expectDesktop), supervisors: existsSync(supervisors), expectSupervisors: existsSync(expectSupervisors) }) };
    const actual = resolveDupScenes(DEFAULT_SIM_WORLD_PACK_ROOT, new Set([desktop]));
    if (actual.length) return { ok: false, reason: 'desktop registration still collides', diff: JSON.stringify(actual) };

    // Recreate the refused pair in the isolated universe and run the actual collision resolver.
    const root = join(ctx.universeRoot, '53578-packs');
    const desktopDir = join(root, 'packs/desktop'), supervisorDir = join(root, 'packs/supervisors');
    mkdirSync(desktopDir, { recursive: true }); mkdirSync(supervisorDir, { recursive: true });
    const original = readFileSync(desktop, 'utf8');
    writeFileSync(join(desktopDir, filename), original);
    const duplicate = join(supervisorDir, filename);
    writeFileSync(duplicate, original.replace('world: desktop', 'world: supervisors'));
    const redOwners = resolveDupScenes(root, new Set([duplicate]));
    if (redOwners.length !== 1 || redOwners[0]?.id !== id || redOwners[0]?.verdict !== 'drop-registration')
      return { ok: false, reason: 'the original duplicate did not reproduce', diff: JSON.stringify(redOwners) };
    rmSync(supervisorDir, { recursive: true });
    if (resolveDupScenes(root, new Set([join(desktopDir, filename)])).length !== 0)
      return { ok: false, reason: 'duplicate remains after repair', diff: 'expected no duplicate registrations' };

    // Synthetic heads: the actual new PR head and its pregate receipt do not exist in this simulation.
    const oldHead = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const newHead = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const pr: PrInfo = { number: 53578, head: newHead, base: 'main', state: 'OPEN', draft: false,
      title: 'Desktop release scene', author: 'fixture', files: ['src/ux-sim/worlds/packs/desktop/' + filename] };
    let receipt: Receipt | null = null;
    let older: string | null = oldHead;
    const base = { head: newHead, dir: root, rawDir: root, host: 'sim-host', focused: ['rules-and-ratchets'], focusedExit: 0 };
    const deps: LandDeps = {
      now: () => new Date('2026-12-23T12:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (_number, head) => receipt?.head === head ? receipt : null,
      olderReceiptHead: () => older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('unexpected live landing'); }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const stale = (await tickLand(deps)).decisions[0];
    older = null;
    receipt = { ...base, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } };
    const failed = (await tickLand(deps)).decisions[0];
    receipt = { ...base, red: { failed: [{ name: 'merge-main', exit: 1 }] } };
    const conflict = (await tickLand(deps)).decisions[0];
    receipt = base;
    const green = (await tickLand(deps)).decisions[0];
    const observed = [stale?.cls, failed?.cls, conflict?.cls, green?.action, green?.head];
    ctx.recorder.event('land-repair.53578', { observed, simulation: true });
    return JSON.stringify(observed) === JSON.stringify(['stale-head', 'pregate-red', 'merge-conflict', 'land', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'])
      ? { ok: true } : { ok: false, reason: 'land tick did not enforce the simulated receipt', diff: JSON.stringify(observed) };
  },
}];
