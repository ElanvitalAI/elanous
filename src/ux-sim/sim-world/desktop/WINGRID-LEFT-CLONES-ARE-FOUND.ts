import { Command } from 'commander';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { encodeCloneMark, type CloneMark } from '../../../land-graph/clone-marks.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2027-01-01T00:00:00.000Z');
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444',
  '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666'];

type Vm = { name: string; uuid: string; state: 'running' | 'stopped'; size: string; description?: string };
const mark = (root: string, name: string, ageDays: number, expiresDays: number, memberName = name): CloneMark => ({
  version: 1, owner: 'OP', purpose: 'Windows office', base: 'win11-arm-golden', memberName,
  createdAt: new Date(NOW - ageDays * 86_400_000).toISOString(),
  expiresAt: new Date(NOW + expiresDays * 86_400_000).toISOString(),
  journalPath: join(root, `${name}.journal.json`), lockPath: join(root, `${name}.lock`),
});

function fixture(root: string) {
  mkdirSync(root, { recursive: true });
  const vms: Vm[] = [
    { name: 'person-mac', uuid: ids[0]!, state: 'running', size: 'not known' },
    { name: 'win11-arm-golden', uuid: ids[1]!, state: 'stopped', size: '80 GB' },
    { name: 'office-working-1', uuid: ids[2]!, state: 'running', size: '42 GB', description: encodeCloneMark(mark(root, 'office-working-1', 2, 2)) },
    { name: 'office-working-2', uuid: ids[3]!, state: 'stopped', size: '41 GB', description: encodeCloneMark(mark(root, 'office-working-2', 10, -2)) },
    { name: 'office-old-marked', uuid: ids[4]!, state: 'stopped', size: '39 GB', description: encodeCloneMark(mark(root, 'office-old-marked', 20, -3)) },
    { name: 'office-old-hand-edited', uuid: ids[5]!, state: 'stopped', size: '38 GB', description: 'elanous-clone-mark/v1 changed by hand' },
  ];
  writeFileSync(join(root, 'office-working-1.journal.json'), JSON.stringify({ members: [{ name: 'office-working-1', phase: 'active' }] }));
  writeFileSync(join(root, 'office-working-2.journal.json'), JSON.stringify({ members: [{ name: 'office-working-2', phase: 'active' }] }));
  mkdirSync(join(root, 'office-working-2.lock'));
  return vms;
}

function makeRun(vms: Vm[], mutate?: (vms: Vm[], listCount: number) => void): PrlRun {
  let listCount = 0;
  return args => {
    const [op, target] = args;
    if (op === 'list') {
      listCount++;
      mutate?.(vms, listCount);
      return { status: 0, stdout: JSON.stringify(vms) };
    }
    const vm = vms.find(item => item.uuid === target);
    if (op === 'status' && vm) return { status: 0, stdout: `VM ${vm.name} ${vm.state}` };
    if (op === 'delete' && vm) { vms.splice(vms.indexOf(vm), 1); return { status: 0, stdout: '' }; }
    return { status: 1, stdout: '', stderr: 'not found' };
  };
}

async function invoke(run: PrlRun) {
  const program = new Command().exitOverride();
  registerWinOfficeCommands(program, undefined, run);
  const output: string[] = [], original = console.log;
  console.log = value => output.push(String(value));
  try { await program.parseAsync(['win', 'clones', '--sweep', '--yes'], { from: 'user' }); }
  finally { console.log = original; }
  return JSON.parse(output.at(-1)!);
}

export async function runCloneScene(root: string, seed: number) {
  rmSync(root, { recursive: true, force: true });
  const vms = fixture(join(root, 'six-pcs'));
  const result = await invoke(makeRun(vms));
  const listedNames = result.listed.map((row: { name: string }) => row.name);
  const expectedListed = ['person-mac', 'win11-arm-golden', 'office-working-1', 'office-working-2', 'office-old-marked', 'office-old-hand-edited'];
  const c1 = result.removed.length === 1 && result.removed[0] === 'office-old-marked' && vms.every(vm => vm.name !== 'office-old-marked');
  const c2 = result.listed.length === 6 && listedNames.join('|') === expectedListed.join('|') && result.listed.every((row: { owner: string; age: string; diskUsage: string }) => row.owner && row.age && row.diskUsage);
  const unknowns = result.listed.filter((row: { name: string; owner: string; age: string; diskUsage: string }) => row.name === 'person-mac' || row.name === 'office-old-hand-edited');
  const c2Unknown = unknowns.every((row: { name: string; owner: string; age: string; diskUsage: string }) => row.owner === 'not known' && row.age === 'not known');

  const tamperRoot = join(root, 'tamper'), tamper = fixture(tamperRoot).filter(vm => vm.name === 'office-old-marked');
  tamper[0]!.description = encodeCloneMark(mark(tamperRoot, 'office-old-marked', 20, -3));
  const tamperResult = await invoke(makeRun(tamper, (rows, count) => { if (count === 2) rows[0]!.description = 'elanous-clone-mark/v1 changed by hand'; }));
  const e1 = tamperResult.removed.length === 0 && tamper.length === 1;

  const startsRoot = join(root, 'starts'), starts = fixture(startsRoot).filter(vm => vm.name === 'office-old-marked');
  const e2 = (await invoke(makeRun(starts, (rows, count) => { if (count === 2) rows[0]!.state = 'running'; }))).removed.length === 0;
  const observed = { seed, listed: result.listed, removed: result.removed, tamperRemoved: tamperResult.removed, startedRemoved: e2 ? [] : ['office-old-marked'] };
  const checks = { C1: c1, C2: c2 && c2Unknown, E1: e1, E2: e2, U1: c1 && result.listed.length === 6 };
  const failures = Object.entries(checks).filter(([, ok]) => !ok).map(([id]) => `${id}: expected true, observed false`);
  return { ok: failures.length === 0, expected: { C1: 'only marked+expired+no journal+no lock+off is removed', C2: 'owner, age and size are listed; unknown is explicit', E1: 'hand-changed mark is retained', E2: 'VM started after listing is retained', U1: 'six synthetic PCs leave exactly one removed' }, observed, failures };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-LEFT-CLONES-ARE-FOUND', title: 'Left-over Windows clones are found safely',
  async run(ctx) {
    const result = await runCloneScene(join(ctx.universeRoot, 'clones'), ctx.seed);
    ctx.recorder.event('win-clones', { ok: result.ok, removed: result.observed.removed, failures: result.failures });
    return result.ok ? { ok: true } : { ok: false, reason: 'clone-sweep', diff: JSON.stringify(result) };
  },
}];
