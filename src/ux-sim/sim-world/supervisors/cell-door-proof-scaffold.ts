// CELL-DOOR-PROOF-SCAFFOLD — the cell door writes the contract, scaffolds the planned scene in the repo and refuses a head whose
// contract scene is unregistered or still red, by name. Scaffolded by `eln work cell new` itself (dogfood · 12-09).
// Drives the real CLI registrar (`eln work cell new|check`) against a throwaway checkout under ctx.universeRoot.
//   C1  cell new → contract (sim proof · status new) ⊕ three scene files in the repo ⊕ E4 = `eln sim run <world>/<SCENE> --cell <ID>`
//   C2  cell check → REFUSE «scene still red: <ref>» while the scaffold is red · REFUSE «not registered» on a head without it ·
//       PASS once the expect row is green
//   E1  new-scene of an existing scene / scene: of an unregistered one → refused, each pointing at the other
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { parse } from 'yaml';
import { loadCellDoorPolicy, planCellNew, registerCellCommands, sceneRegistry } from '../../../kit/cell-door/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runCli(argv: string[]): Promise<{ out: string[]; code: number }> {
  const out: string[] = [];
  const log = console.log; const err = console.error; const prevCode = process.exitCode;
  process.exitCode = 0;
  console.log = (...a: unknown[]) => { out.push(a.join(' ')); };
  console.error = (...a: unknown[]) => { out.push(a.join(' ')); };
  try {
    const cli = new Command().exitOverride();
    registerCellCommands(cli);
    await cli.parseAsync(['node', 'eln', 'cell', ...argv]);
    return { out, code: Number(process.exitCode ?? 0) };
  } finally {
    console.log = log; console.error = err; process.exitCode = prevCode ?? 0;
  }
}

async function runCellDoorSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const repo = mkdtempSync(join(ctx.universeRoot, `cell-door-s${ctx.seed}-`));
  const cell = `DOOR-SIM-${ctx.seed}`;
  const scene = `supervisors/${cell}`;
  const slug = cell.toLowerCase();
  mkdirSync(join(repo, 'src/ux-sim/worlds/packs/supervisors'), { recursive: true });
  writeFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/seed.yaml'), 'schema: 1\nworld: supervisors\nscenarios:\n  - { id: SEED, module: src/ux-sim/sim-world/supervisors/seed.ts }\n');
  const contractFile = join(repo, `${cell}.contract.yaml`);

  // C2 (before): a head that does not carry the scene is refused by name
  writeFileSync(contractFile, `contract: goal-contract@1\ncore:\n  - { id: C1, claim: c, security4: none, proof: { kind: sim, ref: ${scene}, status: new } }\nedges: []\nedges_none_reason: sim\n`);
  const missing = await runCli(['check', cell, '--contract', contractFile, '--repo', repo]);
  if (missing.code !== 1 || !missing.out.join('\n').includes(`scene not registered on this head: ${scene}`)) return { ok: false, reason: 'unregistered-not-named', diff: JSON.stringify(missing) };

  // C1: cell new writes contract ⊕ scaffold ⊕ E4
  const made = await runCli(['new', cell, '--claim', 'the door scaffolds its own scene', '--edge', 'an id already taken', '--world', 'supervisors', '--repo', repo, '--out', join(repo, 'new.contract.yaml'), '--json']);
  const plan = JSON.parse(made.out.at(-1) ?? '{}') as { prMustInclude?: string[]; e4?: { command: string } };
  const files = [`src/ux-sim/sim-world/supervisors/${slug}.ts`, `src/ux-sim/worlds/expect/supervisors/${slug}.json`, `src/ux-sim/worlds/packs/supervisors/${slug}.yaml`];
  if (made.code !== 0 || JSON.stringify([...(plan.prMustInclude ?? [])].sort()) !== JSON.stringify(files) || !files.every(f => existsSync(join(repo, f)))) return { ok: false, reason: 'scaffold-files', diff: JSON.stringify(made) };
  if (plan.e4?.command !== `eln sim run ${scene} --cell ${cell}`) return { ok: false, reason: 'e4-command', diff: JSON.stringify(plan.e4) };
  const written = parse(readFileSync(join(repo, 'new.contract.yaml'), 'utf8')) as { core: { proof: unknown }[] };
  if (JSON.stringify(written.core[0]!.proof) !== JSON.stringify({ kind: 'sim', ref: scene, status: 'new' })) return { ok: false, reason: 'contract-proof', diff: JSON.stringify(written.core) };

  // C2: refused while red · passes once green
  const red = await runCli(['check', cell, '--contract', contractFile, '--repo', repo]);
  if (red.code !== 1 || !red.out.join('\n').includes(`scene still red: ${scene}`)) return { ok: false, reason: 'red-not-named', diff: JSON.stringify(red) };
  const expectFile = join(repo, files[1]!);
  const table = JSON.parse(readFileSync(expectFile, 'utf8')) as { entries: Record<string, Record<string, unknown>> };
  table.entries[scene] = { expect: 'green', greenSince: '2026-12-09', reason: 'sim: made real' };
  writeFileSync(expectFile, JSON.stringify(table));
  const green = await runCli(['check', cell, '--contract', contractFile, '--repo', repo]);
  if (green.code !== 0 || !green.out.join('\n').startsWith(`PASS cell ${cell}`)) return { ok: false, reason: 'green-not-pass', diff: JSON.stringify(green) };

  // E1: each wrong proof kind points at the other
  const policy = loadCellDoorPolicy();
  const registry = sceneRegistry(repo, policy);
  const refusal = (proof: string): string => { try { planCellNew({ id: 'E-ONE', claims: ['c'], edges: ['e'], proofs: [proof] }, policy, registry); return ''; } catch (e) { return String(e); } };
  if (!refusal(`new-scene:${scene}`).includes(`scene:${scene}`) || !refusal('scene:supervisors/NOT-THERE').includes('new-scene:supervisors/NOT-THERE')) {
    return { ok: false, reason: 'edge-kind-refusal', diff: JSON.stringify([refusal(`new-scene:${scene}`), refusal('scene:supervisors/NOT-THERE')]) };
  }
  // Faults use actual filesystem boundaries, not permissions (which differ for privileged runners).
  // Each checked refusal is recorded separately, so a green receipt cannot hide an unexercised fault.
  const fault = async (name: string, args: string[], diagnostic: string): Promise<SimWorldScenarioOutcome | undefined> => {
    const result = await runCli(args);
    if (result.code !== 2 || !result.out.join('\n').includes(diagnostic) || result.out.join('\n').includes('PASS cell')) {
      return { ok: false, reason: `fault-${name}`, diff: JSON.stringify(result) };
    }
    ctx.recorder.event('sup:cell-door-fault', { fault: name, exitCode: result.code, diagnostic });
  };
  const check = ['check', cell, '--repo', repo];
  let failure = await fault('contract-read', [...check, '--contract', join(repo, 'absent.contract.yaml')], 'ENOENT');
  if (failure) return failure;

  // An expectation shard that is a directory is discovered but cannot be read as a file.
  const badExpect = join(repo, 'src/ux-sim/worlds/expect/supervisors/broken.json');
  mkdirSync(badExpect);
  failure = await fault('scene-read', [...check, '--contract', contractFile], 'EISDIR');
  if (failure) return failure;
  // Isolated fixture: remove only the empty directory we just created.
  rmdirSync(badExpect);

  // --no-scaffold isolates the contract write itself from scaffold writes.
  const missingOut = join(repo, 'absent-parent', 'contract.yaml');
  const baseNew = ['new', 'FAULT-NEW', '--claim', 'fault', '--edge', 'fault', '--world', 'supervisors', '--repo', repo];
  failure = await fault('contract-write', [...baseNew, '--no-scaffold', '--out', missingOut], 'ENOENT');
  if (failure) return failure;
  if (existsSync(missingOut)) return { ok: false, reason: 'fault-contract-write-created-file', diff: `unexpected contract file: ${missingOut}` };

  // A file where the expect directory must be blocks the second scaffold write.
  // Verify the contract is not written; earlier scaffold shards may remain (writes are not atomic).
  const blockedRepo = mkdtempSync(join(ctx.universeRoot, `cell-door-fault-s${ctx.seed}-`));
  const blockedExpect = join(blockedRepo, 'src/ux-sim/worlds/expect');
  mkdirSync(join(blockedRepo, 'src/ux-sim/worlds'), { recursive: true });
  writeFileSync(blockedExpect, 'not a directory');
  const blockedContract = join(blockedRepo, 'contract.yaml');
  failure = await fault('scaffold-write', ['new', 'FAULT-SCAFFOLD', '--claim', 'fault', '--edge', 'fault', '--world', 'supervisors', '--repo', blockedRepo, '--out', blockedContract], 'ENOTDIR');
  if (failure) return failure;
  if (existsSync(blockedContract)) return { ok: false, reason: 'fault-scaffold-write-created-contract', diff: `unexpected contract file: ${blockedContract}` };
  ctx.recorder.event('sup:cell-door', { seed: ctx.seed, cell, files: files.length });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CELL-DOOR-PROOF-SCAFFOLD',
    title: 'cell door: contract ⊕ scene scaffold ⊕ E4 · a PR head without its contract scene (or with it red) is refused by name',
    run: runCellDoorSim,
  },
];
