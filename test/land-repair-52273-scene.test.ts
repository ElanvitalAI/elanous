import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healServers } from '../src/guardian/heal-servers.js';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';
import { simWorldScenarios } from '../src/ux-sim/sim-world/supervisors/LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING.js';

test('server scene isolates barrier markers on repeated runs in one universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'heal-52273-repeat-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as never;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(readdirSync(universeRoot).filter(name => name.startsWith('heal-servers-')).length).toBe(2);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('server scene ignores interrupted markers and isolates concurrent runs in one universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'heal-52273-interrupted-'));
  try {
    const interrupted = join(universeRoot, 'heal-servers-interrupted');
    mkdirSync(interrupted);
    writeFileSync(join(interrupted, 'host-room'), '');
    const events: Array<{ outcome: string; steps: Record<string, { outcome: string }> }> = [];
    const ctx = { universeRoot, recorder: { event(_name: string, data: typeof events[number]) { events.push(data); } } } as never;
    const results = await Promise.all([simWorldScenarios[0]!.run(ctx), simWorldScenarios[0]!.run(ctx)]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(events.map(event => event.outcome)).toEqual(['ok', 'ok']);
    expect(events.map(event => Object.keys(event.steps).sort())).toEqual([
      ['guardian-host-sanity', 'host-room', 'host-room-list'],
      ['guardian-host-sanity', 'host-room', 'host-room-list'],
    ]);
    expect(readdirSync(universeRoot).filter(name => name.startsWith('heal-servers-')).length).toBe(3);
    expect(readdirSync(interrupted)).toEqual(['host-room']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('registered server scene exercises the real entrypoint with a synthetic barrier', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'heal-52273-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);

test('registered server scene keeps isolated state across concurrent reruns', async () => {
  const stateRoots = [
    mkdtempSync(join(tmpdir(), 'heal-52273-a-')),
    mkdtempSync(join(tmpdir(), 'heal-52273-b-')),
  ];
  try {
    const results = await Promise.all(stateRoots.map((stateRoot, index) => runSimWorlds({ stateRoot, runId: `proof-${index}`, worldId: 'supervisors', only: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING', seed: index + 1, engine: 'graph', isolate: 'inline', expectBaseFile: null })));
    expect(results.map(result => result.ok)).toEqual([true, true]);
    expect(results.map(result => result.scenarios)).toEqual([
      [expect.objectContaining({ scenario: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING', verdict: 'pass' })],
      [expect.objectContaining({ scenario: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING', verdict: 'pass' })],
    ]);
  } finally {
    for (const stateRoot of stateRoots) rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30000);

test('server healing gives only the cleanup list the room tick dependency', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heal-52273-tick-'));
  try {
    const script = join(dir, 'step.sh');
    writeFileSync(script, `printf '%s' "\${ELANOUS_ROOM_WAIT_FOR_TICK:-unset}" > "$SCENE_DIR/$1"\nprintf '{"outcome":"ok"}\\n'\n`);
    writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify(Object.fromEntries(
      ['host-room', 'guardian-host-sanity', 'host-room-list'].map(name => [name, { command: `sh "$SCENE_SCRIPT" ${name}`, timeout_ms: 10000 }]),
    )));
    const result = await healServers(['host-room', 'guardian-host-sanity', 'host-room-list?'], dir, { ...process.env, ELANOUS_ROOM_WAIT_FOR_TICK: '', SCENE_SCRIPT: script, SCENE_DIR: dir });
    expect(result.outcome).toBe('ok');
    expect(readFileSync(join(dir, 'host-room'), 'utf8')).toBe('unset');
    expect(readFileSync(join(dir, 'guardian-host-sanity'), 'utf8')).toBe('unset');
    expect(readFileSync(join(dir, 'host-room-list'), 'utf8')).toBe('1');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test('server healing keeps an empty child answer as a failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heal-52273-empty-'));
  const script = join(dir, 'step.sh');
  try {
    writeFileSync(script, 'if [ "$2" = "host-room" ]; then exit 0; fi\nprintf \'{"outcome":"ok"}\\n\'\n');
    writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify(Object.fromEntries([
      ['host-room', { command: `sh "$SCENE_SCRIPT" "$SCENE_DIR" host-room`, timeout_ms: 1000 }],
      ['guardian-host-sanity', { command: `sh "$SCENE_SCRIPT" "$SCENE_DIR" guardian-host-sanity`, timeout_ms: 1000 }],
      ['host-room-list', { command: `sh "$SCENE_SCRIPT" "$SCENE_DIR" host-room-list`, timeout_ms: 1000 }],
    ])));
    const result = await healServers(['host-room', 'guardian-host-sanity', 'host-room-list?'], dir, { ...process.env, SCENE_SCRIPT: script, SCENE_DIR: dir });
    expect(result.outcome).toBe('fail');
    expect(result.steps['host-room']?.outcome).toBe('fail');
    expect(result.steps['host-room']?.why).toContain('no answer');
    expect(result.steps['guardian-host-sanity']?.outcome).toBe('ok');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);
