// AN-EMPTY-FORM-IS-NOT-BUILT. 1 January: #66705, #66719, #66824 and #66855 held nothing but the untouched form that `eln sim new` writes.
// Real: that form, the ship ticket, HQ's fetch and push between git repositories, the ledger write. Synthetic: the bodies' commits, the ssh hop and GitHub.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy, readLedger, sendShipHere, takeShipTickets, writeShipResult, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { planSimKitScene } from '../../simkit/scaffold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** What the body left: the form as it was made · the form beside a change of the product · a finished scene alone · a change of the product. */
const BODIES = { 'FORM-ALONE': 'form', 'FORM-AND-WORK': 'form work', 'FINISHED-SCENE': 'scene', 'WORK-ALONE': 'work' } as const;

export async function formScene(root: string) {
  const origin = join(root, 'origin.git'), hq = join(root, 'hq'), host = join(root, 'host'), hop = join(root, 'hop'), dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true }); git(root, 'init', '-q', '--bare', '-b', 'main', origin); git(root, 'clone', '-q', origin, host); git(host, 'checkout', '-q', '-B', 'main');
  const put = (file: string, text: string) => { mkdirSync(dirname(join(host, file)), { recursive: true }); writeFileSync(join(host, file), text); git(host, 'add', '-A'); };
  put('README', 'base\n'); git(host, 'commit', '-qm', 'base'); git(host, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', origin, hq);
  writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
  const base = loadFleetConductorPolicy(undefined, root), policy = { ...base, placement: { ...base.placement, remoteRepo: host }, ship: { ...base.ship, cwd: hq, gitSsh: hop } }, at = new Date('2027-01-01T04:00:00Z');
  let opened = 0;
  const gh = (args: readonly string[]) => ({ ok: true, status: 0, stdout: Buffer.from(args[1] === 'create' ? `https://github.com/example/repo/pull/${++opened}` : '[]'), stderr: Buffer.from('') });
  const ports = { boards: () => ['9.9.9'], preemptible: () => true, mail: () => true, prView: () => null, prReady: () => false,
    shipToHq: (input: Parameters<NonNullable<ConductorPorts['shipToHq']>>[0]) => liveShipToHq(input, policy, hq, gh as never) } as unknown as ConductorPorts;
  const deps: ConductorDeps = { dir, now: at, policy, ports, runId: 'sim' }, goals: Record<string, unknown> = {};
  for (const [id, left] of Object.entries(BODIES)) {
    git(host, 'checkout', '-q', '-B', `capsule/${id}`, 'main');
    if (left !== 'work') for (const [file, text] of Object.entries(planSimKitScene(`fleet/${id}`, { packRoot: 'src/ux-sim/worlds', repoRoot: '.' }).files)) put(file, left === 'scene' ? text.replaceAll('scene not implemented', 'finished') : text);
    if (left.endsWith('work')) put(`src/kit/${id.toLowerCase()}.ts`, `export const id = '${id}';\n`);
    git(host, 'commit', '-qm', id);
    goals[id] = { id, version: '9.9.9', kind: 'implement', world: 'fleet', priority: 'P1', title: `Make ${id}`, done: 'it works', route: 'goal', why: '', status: 'ship', attempts: 0, at: at.toISOString(), triedHosts: [],
      goal: `# Make ${id}\n\nDo it.`, contract: simCellContract(id), host: 'one', summary: 'the body ended', ship: { host: 'one', branch: `capsule/${id}`, tries: 0 } };
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const said: Record<string, string> = {};
  for (const job of await takeShipTickets(deps)) { const sent = await sendShipHere(deps, job); await writeShipResult(deps, job, sent); said[job.goalId] = sent.ok ? 'pull request' : sent.detail.replace(/ at [0-9a-f]{12}/u, ''); }
  const ended = readLedger(deps).goals, branches = git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').trim().split('\n').sort();
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"hq-ship-empty"')).length;
  return { said, opened, branches, status: ended['FORM-ALONE']?.status, attempts: ended['FORM-ALONE']?.attempts, why: ended['FORM-ALONE']?.why, pr: ended['FORM-ALONE']?.pr ?? null, told: ended['FORM-ALONE']?.summary?.includes('not built') === true, events };
}

export const WANT = {
  said: { 'FORM-ALONE': 'nothing to ship: scaffold-only: not built, capsule/FORM-ALONE holds only the empty form of a scene (src/ux-sim/sim-world/fleet/form-alone.ts)', 'FORM-AND-WORK': 'pull request', 'FINISHED-SCENE': 'pull request', 'WORK-ALONE': 'pull request' },
  opened: 3, branches: ['capsule/FINISHED-SCENE', 'capsule/FORM-AND-WORK', 'capsule/WORK-ALONE', 'main'], status: 'verified', attempts: 1, why: '', pr: null, told: true, events: 1,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AN-EMPTY-FORM-IS-NOT-BUILT', title: 'A body that left the form of a scene untouched ends as not built, with no branch and no pull request',
  async run(ctx) {
    const got = await formScene(ctx.universeRoot); ctx.recorder.event('forms', got);
    return Bun.deepEquals(got, WANT) ? { ok: true } : simWorldFailure(JSON.stringify(got));
  },
}];
