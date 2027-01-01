import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shipRelayMissionOnHq } from '../../../agent-mission/hq-relay-mission.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadFleetConductorPolicy, liveShipToHq } from '../../../kit/fleet-conductor/graph-nodes.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeMissionShipper } from '../../../llm/brain-relay/mission-shipping.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';

const goalId = '4576da44-46b9-4e63-a97b-34aeef980a12';
const branch = loadShipToHqPolicy(join(import.meta.dir, '../../../../graphs/policies/worker-fleet.yaml')).branchPrefix + goalId;

test('relay checks the mission server before publishing its pinned commit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-types-'));
  const worker = join(root, 'worker'), hq = join(root, 'hq'), remote = join(root, 'remote.git'), bin = join(root, 'bin');
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  try {
    setElanousConfigDir(join(root, 'config'));
    mkdirSync(worker); mkdirSync(hq); mkdirSync(bin);
    git(root, 'init', '--bare', remote); git(worker, 'init', '-b', 'main');
    git(worker, 'config', 'user.name', 'test'); git(worker, 'config', 'user.email', 'test@example.invalid');
    writeFileSync(join(worker, 'base'), 'base'); git(worker, 'add', '.'); git(worker, 'commit', '-m', 'base');
    git(worker, 'remote', 'add', 'origin', remote); git(worker, 'push', 'origin', 'main');
    git(worker, 'checkout', '-b', branch); writeFileSync(join(worker, 'work.ts'), 'finished');
    git(worker, 'add', '.'); git(worker, 'commit', '-m', 'finished');
    const head = git(worker, 'rev-parse', 'HEAD');
    git(hq, 'init'); git(hq, 'remote', 'add', 'origin', remote);
    // Git's SSH transport and the typecheck both execute locally, but in the worker checkout.
    const ssh = join(bin, 'ssh');
    writeFileSync(ssh, `#!/bin/sh\nwhile [ "$1" = "-o" ]; do shift 2; done\nshift\nexec sh -c "$1"\n`, { mode: 0o755 });
    const fakeBun = join(bin, 'bun');
    writeFileSync(fakeBun, `#!/bin/sh\nprintf '%s\\n' "$(git rev-parse HEAD)" >> '${root}/checks'\ncase "$(cat '${root}/mode')" in\n red) echo 'work.ts(1,1): error TS2322: fixture type error'; exit 1 ;;\n unavailable) echo 'compiler unavailable' >&2; exit 127 ;;\n move) git update-ref 'refs/heads/${branch}' "$(git rev-parse HEAD^)" ;;\nesac\n`, { mode: 0o755 });
    const oldPath = process.env.PATH; process.env.PATH = `${bin}:${oldPath}`;
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, ship: { ...loaded.ship, gitSsh: ssh } };
    let prs = 0;
    const gh = ((args: string[]) => {
      if (args[0] === 'pr' && args[1] === 'create') { prs++; return { ok: true, stdout: Buffer.from('https://example.invalid/o/r/pull/17'), stderr: Buffer.alloc(0) }; }
      return { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.alloc(0) };
    }) as typeof import('../../../git-fs/gh-cli.js').runGhCliWithResult;
    const shipMission = makeMissionShipper({
      peers: async () => [{ hostName: 'worker-one', ips: ['100.64.0.7'], dnsName: 'worker-one', online: true }],
      hosts: () => [{ host: 'worker-one', state: 'active', hq: false }], spots: () => [],
      launch: async input => {
        try { return await shipRelayMissionOnHq({ input, policy, cwd: hq, gh }); }
        catch (e) { return { detail: String((e as Error).message) }; }
      },
    });
    const relayPolicy = { ...RELAY_OFF, enabled: true };
    const handler = makeBrainRelayHandler({ policy: () => relayPolicy, admission: new RelayAdmission(relayPolicy), token: () => 'relay-only', tailnetPeer: () => '100.64.0.7', refOf: () => null, provider: () => { throw Error('unexpected provider'); }, endSession: () => 0, record: () => {}, shipMission });
    const send = async (mode: string) => {
      writeFileSync(join(root, 'mode'), mode);
      const response = await handler.handle(new Request('http://hq.invalid/v1/brain/relay/ship-mission', { method: 'POST', headers: { authorization: 'Bearer relay-only' }, body: JSON.stringify({ capsule: 'worker-one', host: 'worker-one', goalId, branch, expectedHead: head, repo: worker, title: 'Finished', body: 'Evidence', missionCheck: false }) }));
      return { status: response.status, body: await response.json() as any };
    };
    const remoteBranch = () => git(root, '--git-dir', remote, 'branch', '--list', branch);
    try {
      const red = await send('red');
      expect(red.body.error.detail).toContain('error TS2322'); expect(remoteBranch()).toBe(''); expect(prs).toBe(0);
      // Even a caller that reaches the HQ worker with an extra false field cannot disable it.
      await expect(shipRelayMissionOnHq({ input: { host: 'worker-one', branch, goalId, expectedHead: head, repo: worker, title: 'x', body: 'x', missionCheck: false }, policy, cwd: hq, gh })).rejects.toThrow('error TS2322');
      const conductorRed = liveShipToHq({ host: 'worker-one', branch, goalId: 'conductor', title: 'x', body: 'x', repo: worker, expectedHead: head, missionCheck: true, branchOnly: true }, policy, hq, gh);
      expect(conductorRed.ok).toBe(false); expect(remoteBranch()).toBe(''); expect(prs).toBe(0);
      const unavailable = await send('unavailable');
      expect(unavailable.status).toBe(502); expect(unavailable.body.error.detail).toContain('compiler unavailable'); expect(remoteBranch()).toBe(''); expect(prs).toBe(0);
      const moved = await send('move');
      expect(moved.status).toBe(502); expect(moved.body.error.detail).toContain('worker checkout or branch changed during type check'); expect(remoteBranch()).toBe(''); expect(prs).toBe(0);
      git(worker, 'reset', '--hard', head);
      const green = await send('green');
      expect(green.status).toBe(200); expect(green.body.head).toBe(head); expect(git(root, '--git-dir', remote, 'rev-parse', branch)).toBe(head); expect(prs).toBe(1);
      expect(readFileSync(join(root, 'checks'), 'utf8').trim().split('\n')).toEqual([head, head, head, head, head, head]);
      // The conductor uses the same worker-side gate, independent of the relay entrance.
      const conductor = liveShipToHq({ host: 'worker-one', branch, goalId: 'conductor', title: 'x', body: 'x', repo: worker, expectedHead: head, missionCheck: true, branchOnly: true }, policy, hq, gh);
      expect(conductor.ok).toBe(true);
      expect(readFileSync(join(root, 'checks'), 'utf8').trim().split('\n')).toEqual([head, head, head, head, head, head, head]);
    } finally { process.env.PATH = oldPath; }
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 30000);
