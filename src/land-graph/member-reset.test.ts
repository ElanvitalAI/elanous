import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { prlVmLock } from './win-scenario-prlctl-transport.js';
import { registerOfficeMember } from './win-office.js';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { setOfficeResetHold, writeHost } from '../resource-ledger/host-registry.js';
import { readResourceLedger } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { resetOfficeMembers, type ResetDeps } from './member-reset.js';
import type { OfficeDeps } from './win-office.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const base = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
function setup(mode: 'clean' | 'dirty' | 'marker' | 'boot' | 'malformed' | 'unknown' | 'missing' | 'silent' | 'busy' = 'clean') {
  const root = mkdtempSync(join(tmpdir(), 'member-reset-'));
  writeFileSync(join(root, 'local.json'), JSON.stringify({ carrier: 'local', base: 'base', members: [{ name: 'clone', uuid: id, phase: 'prepared' }] }));
  let state = 'running', marker = false, file = true, switches = 0;
  const retired: string[] = [];
  const calls: string[] = [];
  const run: OfficeDeps['run'] = args => {
    calls.push(args[0]!);
    if (args[0] === 'list') return { status: 0, stdout: `ID: {${args[2] === 'base' ? base : args[2] === 'clone2' ? id2 : id}}` };
    if (args[0] === 'snapshot-list') return { status: 0, stdout: mode === 'missing' ? '{}' : '{"{snap}":{"name":"office-ready"}}' };
    if (args[0] === 'status') return { status: 0, stdout: `VM clone ${mode === 'unknown' ? 'unknown' : state}` };
    if (args[0] === 'snapshot-switch') { switches++; state = 'suspended'; marker = mode === 'marker'; file = mode === 'dirty'; return { status: 0, stdout: '' }; }
    if (args[0] === 'resume' || args[0] === 'start') { state = 'running'; return { status: 0, stdout: '' }; }
    if (args[0] === 'exec') {
      const command = args.at(-1)!;
      if (mode === 'silent' && switches) return { status: null, stdout: '', timedOut: true };
      if (command.includes('Set-Content')) { marker = true; return { status: 0, stdout: 'marker-written' }; }
      if (command.includes('ConvertTo-Json')) return { status: 0, stdout: mode === 'malformed' ? '{}' : JSON.stringify({ empty: !file, markerGone: !marker, bootTime: mode === 'boot' && switches % 2 === 0 ? '2026-01-02T00:00:00.000Z' : '2026-01-01T00:00:00.000Z' }) };
      return { status: 0, stdout: '' };
    }
    return { status: 1, stdout: '' };
  };
  const office = { root, base: 'base', run, policy: { snapshot: 'office-ready', timeout_ms: 100, ready_ms: 100 },
    lock: () => ({ unlock() {} }), register: (name: string) => retired.push(name) } as unknown as OfficeDeps;
  const deps: ResetDeps = { office, workDir: 'C:/work', now: () => 100,
    hold: (name, _reason, held) => { if (held) retired.push(name); },
    memberLock: () => { if (mode === 'busy') throw Error('vm-busy'); return { unlock() {} }; } };
  return { root, deps, calls, retired, switches: () => switches, file: () => file };
}

for (const mode of ['clean', 'dirty', 'marker', 'boot', 'malformed', 'unknown', 'missing', 'silent'] as const) test(`reset ${mode} reports observed result`, async () => {
  const f = setup(mode);
  try {
    const receipt = await resetOfficeMembers('local', 'clone', f.deps);
    const row = receipt.members[0]!;
    expect(row.ok).toBe(mode === 'clean');
    expect(row.elapsedMs).toBe(0);
    if (mode === 'clean') {
      expect(row.attempts[0]?.observation).toEqual({ empty: true, markerGone: true, bootTime: '2026-01-01T00:00:00.000Z' });
      expect(f.file()).toBe(false);
      expect(f.switches()).toBe(2);
    } else {
      expect(row.attempts).toHaveLength(2);
      expect(row.excluded).toBe(true);
      expect(f.retired).toEqual(['clone']);
      expect(JSON.parse(readFileSync(join(f.root, 'local.json'), 'utf8')).members[0].error).toBe('Reset failed after two attempts');
    }
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a clean reset preserves the registered member health', async () => {
  const f = setup();
  try {
    const ledgerPath = join(f.root, 'ledger.jsonl');
    writeFileSync(ledgerPath, '');
    const now = new Date('2026-12-05T07:00:00Z');
    const registryDeps = { ledgerPath, now, schema: loadHostTagSchema() };
    const policy = { ...f.deps.office.policy, actor: 'loop:guardian' };
    const register = (name: string, active: boolean) => registerOfficeMember('local', 'base', name, active, policy, registryDeps);
    register('clone', true);
    expect(writeHost({ op: 'set', host: 'clone', by: policy.actor, health: 'ready', reason: 'test observation' }, registryDeps).result).toBe('applied');
    f.deps.hold = (name, reason, held) => setOfficeResetHold(name, policy.actor, reason, held, registryDeps);
    expect((await resetOfficeMembers('local', 'clone', f.deps)).members[0]?.ok).toBe(true);
    const row = foldWorld(readResourceLedger(ledgerPath), now).actors.find(actor => actor.host === 'clone');
    expect(row?.meta.registryState).toBe('active');
    expect(row?.meta.registryHealth).toBe('ready');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('reset hold preserves health while excluding and refuses to undo a concurrent registry change', () => {
  const f = setup();
  try {
    const ledgerPath = join(f.root, 'ledger.jsonl'); writeFileSync(ledgerPath, '');
    const registry = { ledgerPath, schema: loadHostTagSchema() };
    const by = 'loop:guardian', reason = 'Office reset test-hold';
    expect(writeHost({ op: 'add', host: 'clone', kind: 'vm', by, reason: 'create' }, registry).result).toBe('applied');
    expect(writeHost({ op: 'set', host: 'clone', by, health: 'degraded', reason: 'measured' }, registry).result).toBe('applied');
    setOfficeResetHold('clone', by, reason, true, registry);
    let row = foldWorld(readResourceLedger(ledgerPath), new Date()).actors.find(actor => actor.host === 'clone');
    expect(row?.meta.registryState).toBe('retired'); expect(row?.meta.registryHealth).toBe('degraded');
    expect(() => setOfficeResetHold('clone', by, reason, true, registry)).not.toThrow();
    expect(() => setOfficeResetHold('clone', by, 'another reset', true, registry)).toThrow('hold refused');
    expect(writeHost({ op: 'set', host: 'clone', by, health: 'down', reason: 'new observation' }, registry).result).toBe('applied');
    expect(() => setOfficeResetHold('clone', by, reason, false, registry)).toThrow('hold refused');
    row = foldWorld(readResourceLedger(ledgerPath), new Date()).actors.find(actor => actor.host === 'clone');
    expect(row?.meta.registryState).toBe('retired'); expect(row?.meta.registryHealth).toBe('down');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('an unavailable clock is labeled not measured rather than zero', async () => {
  const f = setup();
  try {
    f.deps.now = () => Number.NaN;
    const row = (await resetOfficeMembers('local', 'clone', f.deps)).members[0]!;
    expect(row.ok).toBe(true);
    expect(row.elapsedMs).toBe('not measured');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('member is excluded and journaled before restore and re-enabled only after a clean result', async () => {
  const f = setup();
  try {
    const states: boolean[] = [];
    f.deps.hold = (_name, _reason, held) => { states.push(!held); };
    const original = f.deps.office.run;
    let checked = false;
    f.deps.office.run = (args, timeout) => {
      if (args[0] === 'snapshot-switch') {
        checked = true;
        expect(states).toEqual([false]);
        expect(JSON.parse(readFileSync(join(f.root, 'local.json'), 'utf8')).members[0].error).toBe('Reset interrupted or in progress');
      }
      return original(args, timeout);
    };
    expect((await resetOfficeMembers('local', 'clone', f.deps)).members[0]?.ok).toBe(true);
    expect(checked).toBe(true);
    expect(states).toEqual([false, true]);
    expect(JSON.parse(readFileSync(join(f.root, 'local.json'), 'utf8')).members[0].error).toBeUndefined();
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('all resets each owned member and returns each receipt', async () => {
  const f = setup();
  try {
    const path = join(f.root, 'local.json');
    const journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.members.push({ name: 'clone2', uuid: id2, phase: 'prepared' });
    writeFileSync(path, JSON.stringify(journal));
    const result = await resetOfficeMembers('local', 'all', f.deps);
    expect(result.members.map(m => [m.name, m.ok])).toEqual([['clone', true], ['clone2', true]]);
    expect(f.switches()).toBe(4);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('empty selection and invalid work folder do not touch a VM', async () => {
  const f = setup();
  try {
    const path = join(f.root, 'local.json');
    writeFileSync(path, JSON.stringify({ carrier: 'local', base: 'base', members: [] }));
    await expect(resetOfficeMembers('local', 'all', f.deps)).rejects.toThrow('Member not owned by office');
    f.deps.workDir = '';
    await expect(resetOfficeMembers('local', 'all', f.deps)).rejects.toThrow('Invalid work folder');
    expect(f.calls).not.toContain('snapshot-switch');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a duplicate journal UUID is refused before snapshot operations', async () => {
  const f = setup();
  try {
    const path = join(f.root, 'local.json');
    const journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.members.push({ name: 'other', uuid: id, phase: 'prepared' });
    writeFileSync(path, JSON.stringify(journal));
    await expect(resetOfficeMembers('local', 'all', f.deps)).rejects.toThrow('Duplicate office member UUID');
    expect(f.calls).not.toContain('snapshot-switch');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a process cut during restore leaves the member excluded in the journal', async () => {
  const f = setup();
  try {
    const ledgerPath = join(f.root, 'ledger.jsonl'); writeFileSync(ledgerPath, '');
    const registry = { ledgerPath, schema: loadHostTagSchema() };
    writeHost({ op: 'add', host: 'clone', kind: 'vm', by: 'loop:guardian', reason: 'create' }, registry);
    writeHost({ op: 'set', host: 'clone', by: 'loop:guardian', health: 'ready', reason: 'measured' }, registry);
    const script = `import {appendFileSync} from 'node:fs'; import {setOfficeResetHold} from ${JSON.stringify(join(import.meta.dir, '../resource-ledger/host-registry.ts'))}; import {resetOfficeMembers} from ${JSON.stringify(join(import.meta.dir, 'member-reset.ts'))}; const root=process.env.RESET_ROOT; const run=(a)=>{ if(a[0]==='list')return {status:0,stdout:'ID: {'+(a[2]==='base'?'${base}':'${id}')+'}'}; if(a[0]==='snapshot-list')return {status:0,stdout:'{"{snap}":{"name":"office-ready"}}'}; if(a[0]==='status')return {status:0,stdout:'VM clone running'}; if(a[0]==='snapshot-switch')process.exit(42); if(a[0]==='exec')return {status:0,stdout:a.at(-1).includes('Set-Content')?'marker-written':''}; return {status:1,stdout:''}; }; const office={root,base:'base',run,policy:{snapshot:'office-ready',timeout_ms:${f.deps.office.policy.timeout_ms},ready_ms:${f.deps.office.policy.ready_ms}},lock:()=>({unlock(){}}),register:(name,active)=>appendFileSync(root+'/registrations',name+':'+active+'\\n')}; await resetOfficeMembers('local','clone',{office,workDir:'C:/work',now:()=>100,hold:(name,reason,held)=>{setOfficeResetHold(name,'loop:guardian',reason,held,{ledgerPath:root+'/ledger.jsonl'});appendFileSync(root+'/registrations',name+':'+(!held)+'\\n')},memberLock:()=>({unlock(){}})});`;
    const child = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, RESET_ROOT: f.root }, encoding: 'utf8', timeout: 30000 });
    expect(child.status).toBe(42);
    const row = foldWorld(readResourceLedger(ledgerPath), new Date()).actors.find(actor => actor.host === 'clone');
    expect(row?.meta.registryState).toBe('retired'); expect(row?.meta.registryHealth).toBe('ready');
    expect(readFileSync(join(f.root, 'registrations'), 'utf8')).toBe('clone:false\n');
    expect(JSON.parse(readFileSync(join(f.root, 'local.json'), 'utf8')).members[0].error).toBe('Reset interrupted or in progress');
    f.deps.hold = (name, reason, held) => setOfficeResetHold(name, 'loop:guardian', reason, held, registry);
    expect((await resetOfficeMembers('local', 'clone', f.deps)).members[0]?.ok).toBe(true);
    const recovered = foldWorld(readResourceLedger(ledgerPath), new Date()).actors.find(actor => actor.host === 'clone');
    expect(recovered?.meta.registryState).toBe('active'); expect(recovered?.meta.registryHealth).toBe('ready');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('member lock excludes a second process and releases after completion', () => {
  const root = mkdtempSync(join(tmpdir(), 'member-lock-'));
  const run: OfficeDeps['run'] = () => ({ status: 0, stdout: `ID: {${id}}` });
  const sh = (cmd: string) => { const r = spawnSync('sh', ['-c', cmd], { env: { ...process.env, HOME: root }, encoding: 'utf8' }); return { status: r.status, stdout: r.stdout }; };
  const deps = { run, sh, dir: 'member-lock', ttlSec: 300 };
  const lock = prlVmLock({ vm: 'clone' }, deps);
  const script = `import { carrierSh, prlVmLock } from ${JSON.stringify(join(import.meta.dir, 'win-scenario-prlctl-transport.ts'))}; const r=prlVmLock({vm:'clone'},{run:()=>({status:0,stdout:'ID: {${id}}'}),sh:carrierSh('local'),dir:'member-lock',ttlSec:300}); console.log('reason' in r ? r.reason : 'got'); if ('unlock' in r) r.unlock();`;
  try {
    expect('unlock' in lock).toBe(true);
    const second = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, HOME: root }, encoding: 'utf8', timeout: 30000 });
    expect(second.status).toBe(0);
    expect(second.stdout.trim()).toBe('vm-busy');
    if ('unlock' in lock) lock.unlock();
    const after = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, HOME: root }, encoding: 'utf8', timeout: 30000 });
    expect(after.status).toBe(0);
    expect(after.stdout.trim()).toBe('got');
  } finally { if ('unlock' in lock) lock.unlock(); rmSync(root, { recursive: true, force: true }); }
});

test('an expired member lock with unknown owner is not reclaimed', () => {
  const root = mkdtempSync(join(tmpdir(), 'member-lock-expired-'));
  const run: OfficeDeps['run'] = () => ({ status: 0, stdout: `ID: {${id}}` });
  const sh = (cmd: string) => { const r = spawnSync('sh', ['-c', cmd], { env: { ...process.env, HOME: root }, encoding: 'utf8' }); return { status: r.status, stdout: r.stdout }; };
  const dir = join(root, 'member-lock', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'owner'), 'unknown-owner');
  utimesSync(dir, 1, 1);
  const lock = prlVmLock({ vm: 'clone' }, { run, sh, dir: 'member-lock', ttlSec: 300 });
  try { expect(lock).toEqual({ reason: 'prl-lock-stale' }); }
  finally { if ('unlock' in lock) lock.unlock(); rmSync(root, { recursive: true, force: true }); }
});

test('unknown and busy members are refused before snapshot operations', async () => {
  const f = setup('busy');
  try {
    await expect(resetOfficeMembers('local', 'foreign', f.deps)).rejects.toThrow('Member not owned by office');
    await expect(resetOfficeMembers('local', 'clone', f.deps)).rejects.toThrow('vm-busy');
    expect(f.calls).not.toContain('snapshot-switch');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
