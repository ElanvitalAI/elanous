import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { OfficeDeps } from '../../../land-graph/win-office.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const base = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
type Mode = 'clean' | 'busy' | 'missing' | 'silent' | 'marker';

/** Fake only the external Parallels carrier, with state under the simulated universe. */
export function resetFixture(root: string, mode: Mode) {
  let state = 'running', file = true, marker = true, switches = 0;
  const retired: string[] = [];
  const save = () => writeFileSync(join(root, 'device.json'), JSON.stringify({ state, file, marker, switches, retired }));
  save();
  const run: OfficeDeps['run'] = args => {
    if (args[0] === 'list') return { status: 0, stdout: `ID: {${args[2] === 'base' ? base : id}}` };
    if (args[0] === 'snapshot-list') return { status: 0, stdout: mode === 'missing' ? '{}' : '{"{snap}":{"name":"office-ready"}}' };
    if (args[0] === 'status') return { status: 0, stdout: `VM clone ${state}` };
    if (args[0] === 'snapshot-switch') { switches++; state = 'suspended'; file = false; marker = mode === 'marker'; save(); return { status: 0, stdout: '' }; }
    if (args[0] === 'resume' || args[0] === 'start') { state = 'running'; save(); return { status: 0, stdout: '' }; }
    if (args[0] === 'exec') {
      if (mode === 'silent' && switches) return { status: null, stdout: '', timedOut: true };
      const script = args.at(-1)!;
      if (script.includes('Set-Content')) { marker = true; save(); return { status: 0, stdout: 'marker-written' }; }
      if (script.includes('ConvertTo-Json')) return { status: 0, stdout: JSON.stringify({ empty: !file, markerGone: !marker, bootTime: '2026-01-01T00:00:00.000Z' }) };
      return { status: 0, stdout: '' };
    }
    return { status: 1, stdout: '' };
  };
  const office = { root, base: 'base', run, policy: { snapshot: 'office-ready', timeout_ms: 100, ready_ms: 100 }, lock: () => ({ unlock() {} }), register: (name: string) => { retired.push(name); save(); } } as unknown as OfficeDeps;
  const sh = (cmd: string) => ({ status: 0, stdout: cmd.startsWith('mkdir') ? (mode === 'busy' ? 'busy' : 'got') : '' });
  return { office, sh };
}

export function drive(root: string, mode: Mode, member: string) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'local.json'), JSON.stringify({ carrier: 'local', base: 'base', members: [{ name: 'clone', uuid: id, phase: 'prepared' }] }));
  const preload = join(root, 'preload.ts');
  const officePath = join(import.meta.dir, '../../../land-graph/win-office.ts');
  const transportPath = join(import.meta.dir, '../../../land-graph/win-scenario-prlctl-transport.ts');
  writeFileSync(preload, `import { mock } from 'bun:test';
import * as office from ${JSON.stringify(officePath)};
import * as transport from ${JSON.stringify(transportPath)};
import { resetFixture } from ${JSON.stringify(import.meta.path)};
import { setOfficeResetHold, writeHost } from ${JSON.stringify(join(import.meta.dir, '../../../resource-ledger/host-registry.ts'))};
import { loadHostTagSchema } from ${JSON.stringify(join(import.meta.dir, '../../../kit/resource-facts/host-tags.ts'))};
import * as reset from ${JSON.stringify(join(import.meta.dir, '../../../land-graph/member-reset.ts'))};
const f = resetFixture(${JSON.stringify(root)}, ${JSON.stringify(mode)});
const realLiveResetDeps = reset.liveResetDeps;
const registry = { ledgerPath: ${JSON.stringify(join(root, 'ledger.jsonl'))}, schema: loadHostTagSchema() };
writeHost({ op: 'add', host: 'clone', kind: 'vm', by: 'loop:guardian', reason: 'test clone' }, registry);
writeHost({ op: 'set', host: 'clone', by: 'loop:guardian', health: 'ready', reason: 'test observation' }, registry);
mock.module(${JSON.stringify(officePath)}, () => ({ ...office, liveOfficeDeps: async () => f.office }));
mock.module(${JSON.stringify(transportPath)}, () => ({ ...transport, carrierSh: () => f.sh }));
mock.module(${JSON.stringify(join(import.meta.dir, '../../../land-graph/member-reset.ts'))}, () => ({ ...reset, liveResetDeps: (carrier, office) => ({ ...realLiveResetDeps(carrier, office), hold: (name, reason, held) => { setOfficeResetHold(name, 'loop:guardian', reason, held, registry); if (held) f.office.register(name, false); } }) }));
await import(${JSON.stringify(join(import.meta.dir, '../../../../bin/elanous.mjs'))});`);
  const result = spawnElanousSync(['--test=' + join(root, 'state'), 'win', 'office', 'reset', '--carrier', 'local', '--member', member], {
    bin: preload, stateDir: join(root, 'state'), cwd: join(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 30000,
    env: { ...process.env, NODE_ENV: 'development', ELANOUS_CAPSULE_PROD_DISPATCH: undefined },
  });
  const output = String(result.stdout).trim().split('\n').at(-1) ?? '';
  let receipt: any;
  try { receipt = JSON.parse(output); } catch { /* A refusal emits no receipt. */ }
  const device = JSON.parse(readFileSync(join(root, 'device.json'), 'utf8'));
  const registry = foldWorld(readResourceLedger(join(root, 'ledger.jsonl')), new Date()).actors.find(actor => actor.host === 'clone');
  return { receipt, error: String(result.stderr), exit: result.status, ...device, registry: registry?.meta };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-CLEAN-START-BETWEEN-PARTS',
  title: 'A Windows office clone starts clean between parts',
  async run(ctx) {
    const clean = drive(join(ctx.universeRoot, 'clean'), 'clean', 'clone');
    const foreign = drive(join(ctx.universeRoot, 'foreign'), 'clean', 'other');
    const busy = drive(join(ctx.universeRoot, 'busy'), 'busy', 'clone');
    const missing = drive(join(ctx.universeRoot, 'missing'), 'missing', 'clone');
    const silent = drive(join(ctx.universeRoot, 'silent'), 'silent', 'clone');
    const marker = drive(join(ctx.universeRoot, 'marker'), 'marker', 'clone');
    const row = clean.receipt?.members?.[0];
    const checks = [
      { id: 'mark-and-work-gone', ok: clean.exit === 0 && row?.ok === true && row?.attempts?.[0]?.observation?.markerGone === true && row?.attempts?.[0]?.observation?.empty === true && clean.file === false && clean.marker === false, detail: `Expected clean work folder and absent marker; observed ${JSON.stringify(clean)}` },
      { id: 'registry-health-preserved', ok: clean.registry?.registryState === 'active' && clean.registry?.registryHealth === 'ready' && missing.registry?.registryState === 'retired' && missing.registry?.registryHealth === 'ready', detail: `Expected clean active/ready and failed retired/ready; observed clean=${JSON.stringify(clean.registry)}, failed=${JSON.stringify(missing.registry)}` },
      { id: 'boot-and-time-observed', ok: row?.attempts?.[0]?.observation?.bootTime === '2026-01-01T00:00:00.000Z' && row?.attempts?.[0]?.baselineBootTime === '2026-01-01T00:00:00.000Z' && typeof row?.elapsedMs === 'number' && row.elapsedMs >= 0, detail: `Expected snapshot boot and measured elapsed time; observed ${JSON.stringify(row)}` },
      { id: 'unowned-and-busy-refused', ok: foreign.exit !== 0 && foreign.error.includes('not owned') && busy.exit !== 0 && busy.error.includes('vm-busy') && foreign.switches === 0 && busy.switches === 0, detail: `Expected refusal before restore; observed foreign=${foreign.error}, busy=${busy.error}` },
      { id: 'missing-snapshot-excluded', ok: missing.exit !== 0 && missing.receipt?.members?.[0]?.ok === false && missing.receipt?.members?.[0]?.attempts?.length === 2 && missing.retired[0] === 'clone' && missing.switches === 0, detail: `Expected two failures and exclusion for missing snapshot; observed ${JSON.stringify(missing)}` },
      { id: 'windows-silent-excluded', ok: silent.exit !== 0 && silent.receipt?.members?.[0]?.ok === false && silent.receipt?.members?.[0]?.attempts?.length === 2 && silent.retired[0] === 'clone', detail: `Expected two failures and exclusion for silent Windows; observed ${JSON.stringify(silent)}` },
      { id: 'remaining-marker-excluded', ok: marker.exit !== 0 && marker.receipt?.members?.[0]?.ok === false && marker.receipt?.members?.[0]?.attempts?.length === 2 && marker.retired[0] === 'clone', detail: `Expected two failures and exclusion for a remaining marker; observed ${JSON.stringify(marker)}` },
    ];
    const failed = checks.find(c => !c.ok);
    return failed ? simWorldFailure(failed.id, failed.detail) : { ok: true };
  },
}];
