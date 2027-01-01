// Normalize the address of a contract at the write door, not at signature time.
import { SIM_WORLD_IDS, type SimWorldPackId } from '../../ux-sim/sim-world/types.js';
import { proofRows, sceneRef } from './settled.js';
import type { GoalContract } from './index.js';

export function contractRowDevice(contract: GoalContract): GoalContract {
  // C0 is a parser-generated availability row, not a proof of the cell's promise.
  const folders = new Set(proofRows(contract).filter(row => row.id !== 'C0').flatMap(row => {
    const ref = sceneRef(row.proof);
    const match = ref && /^([\w-]+)\/[A-Z][A-Z0-9-]*$/u.exec(ref);
    return match ? [match[1]!] : [];
  }));
  if (folders.size > 1) throw new Error('The proof rows name different scene folders.');
  const folder = [...folders][0];
  if (!folder || !contract.sim || folder === contract.sim.device || !SIM_WORLD_IDS.includes(folder as SimWorldPackId)) return contract;
  // An automatically added C0 described the old address; the normal parser adds the right one if needed.
  const core = contract.core.filter(row => !(row.id === 'C0' && row.claim === `build sim device ${contract.sim!.device}` && row.proof.ref === `${contract.sim!.device}/BUILD-SIM-DEVICE`));
  return { ...contract, core, sim: { ...contract.sim, device: folder as SimWorldPackId } };
}

/** Replace only an unregistered name belonging to this cell, and only with its unique registered counterpart. */
export function contractSceneNames(contract: GoalContract, cell: string, byWorld: (world: string) => ReadonlySet<string> | undefined, worlds: readonly string[], say: (message: string) => void = console.warn): GoalContract {
  const own = cell, names = [own, `GOAL-${own}`, `${own}-PROOF`, `GOAL-${own}-PROOF`];
  const hits = [...new Set(worlds)].flatMap(world => names.filter(name => byWorld(world)?.has(name)).map(name => `${world}/${name}`));
  const missing = new Set(proofRows(contract).flatMap(row => {
    const ref = sceneRef(row.proof), parts = ref?.split('/');
    return (row.proof.kind === 'sim' || row.proof.kind === 'synthetic') && parts?.length === 2 && names.includes(parts[1]!) && !byWorld(parts[0]!)?.has(parts[1]!) ? [ref!] : [];
  }));
  if (!missing.size) return contract;
  if (hits.length !== 1) { say(`${cell}: ${hits.length === 0 ? 'no registered scene names this cell' : 'more than one registered scene names this cell'}; the scene name was not changed.`); return contract; }
  const row = <T extends { proof: import('./index.js').GoalProof }>(r: T): T => {
    const ref = sceneRef(r.proof);
    return ref && missing.has(ref) ? { ...r, proof: { ...r.proof, ref: r.proof.ref.replace(ref, hits[0]!), planned: ref } } : r;
  };
  return { ...contract, core: contract.core.map(row), edges: contract.edges.map(row), ...(contract.universe ? { universe: contract.universe.map(row) } : {}) };
}
