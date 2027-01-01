import { expect, test } from 'bun:test';
import { decideContainers, prepareContainersCard } from './containers-button.js';
import { containerWorld } from '../ux-sim/sim-world/cli/container-engine-world.js';

test('WSL with Ubuntu and no engine offers only the engine step with full pre-install card', async () => {
  const world = containerWorld();
  try {
    const card = await prepareContainersCard({ platform: 'wsl', run: world.run });
    expect(card).toMatchObject({
      title: 'Install container engine',
      status: 'needs-confirmation',
      reason: 'This app needs a container engine to run.',
      checks: 'Checked WSL system Ubuntu without installing anything (absent, systemd active).',
      readOnlyChecks: {
        readOnly: true,
        platform: 'wsl',
        probeState: 'absent',
        distribution: 'Ubuntu',
        user: 'person',
        systemd: true,
        compose: false,
        version: null,
        source: null,
      },
      platformWarning: 'The engine runs inside a WSL Linux system, not Docker Desktop.',
      steps: ['engine'],
      packages: ['docker-ce', 'docker-ce-cli', 'containerd.io', 'docker-buildx-plugin', 'docker-compose-plugin'],
      downloadMb: 85,
      diskMb: 340,
      sizeLabel: '85 MB download, 340 MB on disk',
      choices: ['Install engine', 'Cancel'],
      choiceItems: [
        { id: 'install-engine', label: 'Install engine', kind: 'primary' },
        { id: 'cancel', label: 'Cancel', kind: 'secondary' },
      ],
    });
    expect(card.warnings).toEqual([
      'The engine runs inside a WSL Linux system, not Docker Desktop.',
      'No Docker Desktop, no other tool, and no restart of Windows.',
      'The user person may then use the engine, which is as strong as administrator rights inside Ubuntu.',
    ]);
    expect(world.packages()).toEqual(['bash']);
    expect(world.has('var/lib/elanous')).toBe(false);
  } finally { world.close(); }
});

test('stopped engine with compose offers start only and zero download', async () => {
  const world = containerWorld({ packages: ['docker-ce', 'docker-compose-plugin'], engine: 'stopped' });
  try {
    const card = await prepareContainersCard({ platform: 'wsl', run: world.run });
    expect(card).toMatchObject({
      title: 'Start container engine',
      status: 'needs-confirmation',
      steps: ['engine'],
      packages: [],
      downloadMb: 0,
      diskMb: 0,
      sizeLabel: '0 MB download, 0 MB on disk',
      choices: ['Start engine', 'Cancel'],
      choiceItems: [
        { id: 'start-engine', label: 'Start engine', kind: 'primary' },
        { id: 'cancel', label: 'Cancel', kind: 'secondary' },
      ],
    });
    expect(world.packages()).toEqual(['bash', 'docker-ce', 'docker-compose-plugin']);
  } finally { world.close(); }
});

test('WSL without systemd is unavailable before installation begins', async () => {
  const world = containerWorld({ systemd: false });
  try {
    const card = await prepareContainersCard({ platform: 'wsl', run: world.run });
    expect(card).toMatchObject({
      title: 'Container engine unavailable',
      status: 'unavailable',
      readOnlyChecks: { probeState: 'absent', systemd: false },
      packages: [],
      downloadMb: 0,
      diskMb: 0,
      choices: ['Cancel'],
    });
    expect(card.message).toContain('systemd=true');
    expect(world.packages()).toEqual(['bash']);
  } finally { world.close(); }
});

test('unknown WSL state, missing WSL, and Docker Desktop shim are unavailable', async () => {
  for (const options of [
    { systems: ['Ubuntu'], list: ['silent'] as const },
    { wsl: 'none' as const },
    { desktop: 'silent' as const },
  ]) {
    const world = containerWorld(options);
    try {
      const card = await prepareContainersCard({ platform: 'wsl', run: world.run });
      expect(card).toMatchObject({ status: 'unavailable', packages: [], choices: ['Cancel'] });
      expect(world.packages()).toEqual(['bash']);
    } finally { world.close(); }
  }
});

test('Linux reports its own warning, repeated reads are identical, and ready engine needs no choices', async () => {
  const world = containerWorld();
  try {
    const input = { platform: 'linux' as const, run: world.run };
    const first = await decideContainers(input);
    expect(first.status).toBe('needs-confirmation');
    expect(first.warnings[0]).toBe('The engine runs on this Linux system and may require administrator permission.');
    expect(await decideContainers(input)).toEqual(first);
    expect(world.packages()).toEqual(['bash']);
  } finally { world.close(); }

  const readyWorld = containerWorld({ packages: ['docker-ce', 'docker-compose-plugin'], engine: 'running' });
  try {
    expect(await prepareContainersCard({ platform: 'wsl', run: readyWorld.run })).toMatchObject({
      title: 'Container engine ready',
      status: 'ready',
      steps: [],
      packages: [],
      choices: [],
    });
  } finally { readyWorld.close(); }
});

test('probe failure becomes unavailable, never ready or planned', async () => {
  const card = await prepareContainersCard({
    platform: 'wsl',
    run: async () => { throw new Error('probe crashed'); },
  });
  expect(card).toMatchObject({
    status: 'unavailable',
    packages: [],
    downloadMb: 0,
    diskMb: 0,
    choices: ['Cancel'],
    message: 'probe crashed',
  });
});
