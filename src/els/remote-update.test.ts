import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostRegistry, registeredHostAtExecution, type FederatedHost } from './hosts.js';
import { remoteProgressLines, remoteRefusal, remoteUpdateActor, remoteUpdateCommand, runRemoteUpdate, translateRemoteRows } from './remote-update.js';
import { updateResultsTable, updateSummary } from './update-all.js';

test('synthetic remote runtime survives translation and is counted as other runtime', () => {
  const panes = [{ address: 'aws1:w/t/p', host: 'aws1', reach: 'up', seat: 'TC', state: 'working', cwd: '/tmp', kind: 'pty' }];
  const rows = translateRemoteRows('aws1', panes, [{ tab: 'local:w/t/p', seat: 'TC', runtime: 'codex', result: 'skipped', detail: 'no migration' }]);
  expect(rows).toEqual([{ tab: 'aws1:w/t/p', seat: 'TC', runtime: 'codex', result: 'skipped', detail: 'no migration' }]);
  expect(updateResultsTable(rows)).toContain('| aws1:w/t/p | TC | codex | skipped | no migration |');
  expect(updateSummary(rows)).toContain('other runtimes: 1 (no migration needed)');
});

test('remote runtime remains optional for old receipts but rejects malformed values', () => {
  const panes = [{ address: 'aws1:w/t/p', host: 'aws1', reach: 'up', seat: 'TC', state: 'working', cwd: '/tmp' }];
  const row = { tab: 'local:w/t/p', seat: 'TC', result: 'skipped' as const, detail: 'old receipt' };
  expect(translateRemoteRows('aws1', panes, [row])).toEqual([{ ...row, tab: 'aws1:w/t/p' }]);
  expect(() => translateRemoteRows('aws1', panes, [{ ...row, runtime: 123 as unknown as string }])).toThrow('invalid remote pane receipt');
});

test('remote progress rejects split UTF-8 and control characters in arbitrary stderr', () => {
  const output: string[] = [];
  const lines = remoteProgressLines('node-b', line => output.push(line));
  const data = Buffer.from('남은 자리 2\nELS_UPDATE_PROGRESS remaining=2 eta=3\x1b[31m\nELS_UPDATE_PROGRESS remaining=1 eta=2\n');
  lines.write(data.subarray(0, 2));
  expect(output).toEqual([]);
  for (let i = 2; i < data.length; i++) lines.write(data.subarray(i, i + 1));
  lines.end();
  expect(output).toEqual(['[node-b] Remaining seats: 1 · 2s remaining']);
});

test('remote progress accepts only complete numeric records, never arbitrary stderr or split secrets', () => {
  const output: string[] = [];
  const lines = remoteProgressLines('node-b', line => output.push(line));
  const data = Buffer.from('token=secret-value /private/path\nELS_UPDATE_PROGRESS remaining=2 eta=35\nELS_UPDATE_PROGRESS remaining=3 eta=4 token=secret-value\n' + 'x'.repeat(200) + 'ELS_UPDATE_PROGRESS remaining=7 eta=8\n');
  for (let i = 0; i < data.length; i += 3) lines.write(data.subarray(i, i + 3));
  lines.write(Buffer.from('unfinished token=secret-value /private/path'));
  lines.end();
  expect(output).toEqual(['[node-b] Remaining seats: 2 · 35s remaining']);
});

test('registered remote update requires a URL-matched SSH target and a pinned known_hosts file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-remote-'));
  const hosts = join(dir, 'hosts.json');
  const known = join(dir, 'known_hosts');
  writeFileSync(known, '100.122.206.119 ssh-ed25519 AAAA\n', { mode: 0o600 });
  const entry = { name: 'aws1', baseUrl: 'http://100.122.206.119:18793', update: {
    sshTarget: 'ubuntu@100.122.206.119', knownHostsFile: known, catchUpSeat: 'TC',
    home: '/tmp/remote home', stateRoot: '/tmp/remote state', cwd: '/tmp/remote cwd', bin: '/usr/local/bin/eln',
  } };
  writeFileSync(hosts, JSON.stringify({ hosts: [entry] }));
  const registered = loadHostRegistry(hosts);
  expect(registered.rejected).toEqual([]);
  const command = remoteUpdateCommand(registered.hosts[0]!, 'a'.repeat(40));
  expect(command.argv).toContain('StrictHostKeyChecking=yes');
  expect(command.argv).toContain(`UserKnownHostsFile=${known}`);
  expect(command.argv).toContain('GlobalKnownHostsFile=/dev/null');
  expect(command.argv).toContain('HostName=100.122.206.119');
  expect(command.script).toContain("HOME='/tmp/remote home'");
  expect(command.script).toContain('ELS_UPDATE_ALL_BEFORE=');
  expect(command.script).toContain('ELS_UPDATE_ALL_REFUSED=desired-mirror-not-written');
  expect(command.script).toContain('self-update --catch-up --seat TC --json');
  expect(command.script).toContain('side update-all --local-only --json');
  expect(command.script).toContain("self-update --catch-up --seat TC --json --expected-desired 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'");
  expect(command.script).toContain("side update-all --local-only --json --expected-desired 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'");
  writeFileSync(hosts, JSON.stringify({ hosts: [{ ...entry, update: { ...entry.update, sshTarget: 'ubuntu@100.122.206.118' } }] }));
  expect(loadHostRegistry(hosts).rejected[0]).toContain('HostName differs');
  writeFileSync(hosts, JSON.stringify({ hosts: [{ ...entry, update: { ...entry.update, knownHostsFile: '' } }] }));
  expect(loadHostRegistry(hosts).rejected[0]).toContain('knownHostsFile must be absolute');
  writeFileSync(hosts, JSON.stringify({ hosts: [{ ...entry, update: { ...entry.update, knownHostsFile: `${known} ${known}` } }] }));
  expect(loadHostRegistry(hosts).rejected[0]).toContain('single literal file');
  writeFileSync(hosts, JSON.stringify({ hosts: [{ ...entry, update: { ...entry.update, catchUpSeat: undefined } }] }));
  expect(loadHostRegistry(hosts).rejected[0]).toContain('catchUpSeat must be');
});

test('remote OP ownership refuses before an SSH child can bypass its HITL', async () => {
  const host = { name: 'aws1', baseUrl: 'http://100.122.206.119:18793',
    update: { sshTarget: 'ubuntu@100.122.206.119', knownHostsFile: '/missing', catchUpSeat: 'OP' as const } };
  await expect(runRemoteUpdate(host, [], 'a'.repeat(40))).rejects.toThrow('remote OP seat requires');
  await expect(runRemoteUpdate({ ...host, update: { ...host.update, catchUpSeat: 'TC' as const } },
    [{ address: 'aws1:w/t/p', host: 'aws1', reach: 'up', seat: 'OP', state: 'working', cwd: '/tmp' }], 'a'.repeat(40)))
    .rejects.toThrow('remote OP seat requires');
  await expect(runRemoteUpdate({ ...host, update: { ...host.update, catchUpSeat: 'TC' as const } },
    [{ address: 'aws1:w/t/p', host: 'aws1', reach: 'up', state: 'working', cwd: '/tmp' }], 'a'.repeat(40)))
    .rejects.toThrow('remote seat identity unavailable');
});

test('a host registry changed between listing and the SSH effect revokes the selected host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-remote-race-'));
  const path = join(dir, 'hosts.json');
  const before = { hosts: [{ name: 'aws1', baseUrl: 'http://100.122.206.119:18794', update: {
    sshTarget: 'ubuntu@100.122.206.119', knownHostsFile: '/tmp/pin', catchUpSeat: 'TC',
  } }] };
  writeFileSync(path, JSON.stringify(before));
  const snapshot = loadHostRegistry(path);
  expect(registeredHostAtExecution(path, snapshot, 'aws1').baseUrl).toBe(before.hosts[0]!.baseUrl);
  writeFileSync(path, JSON.stringify({ hosts: [{ ...before.hosts[0], baseUrl: 'http://100.122.206.119:18795' }] }));
  expect(() => registeredHostAtExecution(path, snapshot, 'aws1')).toThrow('changed after listing');
});

// REMOTE-UPDATE-TRANSPORT (11-30): hostb / hostc tabs came back «remote result unavailable» for 9 days.
test('a seatless remote pane may come back named by its own folder only', () => {
  const panes = [{ address: 'hostb:w/t/p', host: 'hostb', reach: 'up', seat: null, state: 'working', cwd: '/Users/x/hq/seats/HAND-17' }];
  const row = { tab: 'hostb:w/t/p', seat: 'HAND-17', result: 'updated' as const, detail: 'cccccccccccc', runtime: 'eln' };
  expect(translateRemoteRows('hostb', panes, [row])).toEqual([{ tab: 'hostb:w/t/p', seat: 'HAND-17', result: 'updated', detail: 'cccccccccccc', runtime: 'eln' }]);
  expect(() => translateRemoteRows('hostb', panes, [{ ...row, seat: 'HAND-18' }])).toThrow('unexpected remote pane or seat');
  // a pane the parent listed with a seat keeps it: the child cannot rename it
  expect(() => translateRemoteRows('hostb', [{ ...panes[0]!, seat: 'TC' }], [row])).toThrow('unexpected remote pane or seat');
  // an unidentified row stays seatless
  expect(translateRemoteRows('hostb', panes, [{ ...row, seat: '', result: 'failed' }])[0]!.seat).toBe('');
});

test('a seatless remote pane in a seats/OP folder is OP: refused before any SSH child', async () => {
  const host = { name: 'hostb', baseUrl: 'http://100.64.0.7:8790',
    update: { sshTarget: 'user@100.64.0.7', knownHostsFile: '/missing', catchUpSeat: 'TC' as const } };
  await expect(runRemoteUpdate(host, [{ address: 'hostb:w/t/p', host: 'hostb', reach: 'up', seat: null, state: 'working', cwd: '/Users/x/hq/seats/OP' }], 'a'.repeat(40)))
    .rejects.toThrow('remote OP seat requires');
});

test('the remote before-step writes the HQ desired sha on a follower host whatever the file held', () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-remote-mirror-'));
  const known = join(dir, 'known_hosts');
  writeFileSync(known, '100.64.0.7 ssh-ed25519 AAAA\n', { mode: 0o600 });
  const desired = 'c'.repeat(40);
  const { script } = remoteUpdateCommand({ name: 'hostb', baseUrl: 'http://100.64.0.7:8790',
    update: { sshTarget: 'user@100.64.0.7', knownHostsFile: known, catchUpSeat: 'TC' } }, desired);
  // the first two lines are `set -eu` and the before-step; run them for real in a temp HOME
  const before = script.split('\n').slice(0, 2).join('\n');
  const home = join(dir, 'home');
  const rail = join(home, 'elanous-hq/seat-state/OP/rail');
  mkdirSync(join(home, '.local/share/elanous'), { recursive: true });
  writeFileSync(join(home, '.local/share/elanous/install.json'), JSON.stringify({ commit: 'd'.repeat(40) }));
  const run = () => spawnSync('sh', ['-s'], { input: before, env: { ...process.env, HOME: home }, encoding: 'utf8' });
  // absent → mirror written, before receipt printed
  let r = run();
  expect(r.status).toBe(0);
  expect(r.stdout).toContain(`ELS_UPDATE_ALL_BEFORE={"commit":"${'d'.repeat(40)}"}`);
  expect(JSON.parse(readFileSync(join(rail, 'DESIRED.json'), 'utf8'))).toMatchObject({ sha: desired, mirrorOf: 'HQ' });
  // a stale HQ mirror → rewritten
  writeFileSync(join(rail, 'DESIRED.json'), JSON.stringify({ sha: 'e'.repeat(40), mirrorOf: 'HQ' }));
  r = run();
  expect(r.status).toBe(0);
  expect(JSON.parse(readFileSync(join(rail, 'DESIRED.json'), 'utf8')).sha).toBe(desired);
  // 11-30 09:0x: a verbatim copy scp'd from HQ (no mirror mark) naming an older sha → rewritten too, the old sha kept as prev
  writeFileSync(join(rail, 'DESIRED.json'), JSON.stringify({ sha: 'e'.repeat(40), by: 'OP', hosts: '' }));
  r = run();
  expect(r.status).toBe(0);
  expect(JSON.parse(readFileSync(join(rail, 'DESIRED.json'), 'utf8'))).toMatchObject({ sha: desired, mirrorOf: 'HQ', prev: 'e'.repeat(40) });
  // already the approved sha (any shape) → left as it is
  writeFileSync(join(rail, 'DESIRED.json'), JSON.stringify({ sha: desired, by: 'OP' }));
  r = run();
  expect(r.status).toBe(0);
  expect(JSON.parse(readFileSync(join(rail, 'DESIRED.json'), 'utf8'))).toEqual({ sha: desired, by: 'OP' });
  // unreadable → rewritten from HQ
  writeFileSync(join(rail, 'DESIRED.json'), '{not json');
  r = run();
  expect(r.status).toBe(0);
  expect(JSON.parse(readFileSync(join(rail, 'DESIRED.json'), 'utf8'))).toMatchObject({ sha: desired, mirrorOf: 'HQ', prev: null });
  // the after-step refuses with a tagged code the parent can name
  const after = script.split('\n')[3]!;
  r = spawnSync('sh', ['-s'], { input: `set -eu\n${after}`, env: { ...process.env, HOME: home }, encoding: 'utf8' });
  expect(r.status).toBe(2);
  expect(remoteRefusal('', r.stderr)).toBe('refused: installed-differs');
});

test('the parent names the refusing step from fixed-shape lines only, never arbitrary remote output', () => {
  expect(remoteRefusal('', 'noise\nELS_UPDATE_ALL_REFUSED=desired-mirror-not-written\n')).toBe('refused: desired-mirror-not-written');
  expect(remoteRefusal('{"exitCode":2,"installedVersion":null,"decision":null,"restarted":false,"reason":"--catch-up requires a readable dev-channel install record; refusing normal update; gate closed"}\n', ''))
    .toBe('catch-up: --catch-up requires a readable dev-channel install record; refusing normal update; gate closed');
  expect(remoteRefusal('{"exitCode":0,"reason":"hostb: behind, rail not allowed by current phase"}\n', 'token=secret /private/path')).toBe('remote output omitted');
  expect(remoteRefusal('', 'ELS_UPDATE_ALL_REFUSED=../../etc secret')).toBe('remote output omitted');
});

// UPDATE-ALL-REMOTE-ACTOR (12-01 01:49): «catch-up: rail ledger refused: no actor» on minim5·node-b — the SSH child had no actor.
test('remote actor: ELANOUS_ACTOR, then ELANOUS_TRACK, then els-update-all:<seat>; an unshaped value falls through', () => {
  expect(remoteUpdateActor({ ELANOUS_ACTOR: 'cron:rail-regular-2h', ELANOUS_TRACK: 'OP' }, 'OP')).toBe('cron:rail-regular-2h');
  expect(remoteUpdateActor({ ELANOUS_TRACK: 'OP' }, 'RES-INFRA')).toBe('OP');
  expect(remoteUpdateActor({}, 'OP')).toBe('els-update-all:OP');
  expect(remoteUpdateActor({ ELANOUS_ACTOR: 'rm -rf /', ELANOUS_TRACK: '' }, 'RES-INFRA')).toBe('els-update-all:RES-INFRA');
  expect(remoteUpdateActor({}, null)).toBe('els-update-all:unknown');
});

test('the remote catch-up and update-all lines both carry the caller actor; no actor keeps the old env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-remote-actor-'));
  const known = join(dir, 'known_hosts');
  writeFileSync(known, '100.64.0.7 ssh-ed25519 AAAA\n', { mode: 0o600 });
  const host: FederatedHost = { name: 'hostb', baseUrl: 'http://100.64.0.7:8790', update: { sshTarget: 'user@100.64.0.7', knownHostsFile: known, catchUpSeat: 'TC' } };
  const lines = remoteUpdateCommand(host, 'c'.repeat(40), 'OP').script.split('\n');
  expect(lines.filter(line => line.includes(' self-update --catch-up '))).toEqual([
    `env COORD_ID=RES-INFRA ELANOUS_ACTOR='OP' 'eln' self-update --catch-up --seat TC --json --expected-desired '${'c'.repeat(40)}'`]);
  expect(lines.filter(line => line.includes(' side update-all '))).toEqual([
    `env COORD_ID=RES-INFRA ELANOUS_ACTOR='OP' 'eln' side update-all --local-only --json --expected-desired '${'c'.repeat(40)}'`]);
  expect(remoteUpdateCommand(host, 'c'.repeat(40)).script).not.toContain('ELANOUS_ACTOR');
  expect(() => remoteUpdateCommand(host, 'c'.repeat(40), "x'; rm -rf /")).toThrow('hostb: invalid rail actor');
});
