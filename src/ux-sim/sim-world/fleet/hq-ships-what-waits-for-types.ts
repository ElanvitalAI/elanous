// HQ-SHIPS-WHAT-WAITS-FOR-TYPES — 12-23: eleven missions had finished a repair and could not push it: the type check before the push found no
// memory on their server, so the body stopped it, and the commit stayed there.
// Real: placing, the launch script with its push hook on a real checkout, the question HQ asks about a mission, harvest, ship and git.
// Synthetic: the ssh hop, the mission's own word, what the type check answers, and GitHub.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, liveShipToHq, missionLaunchScript, nodePlace, runConductorNode, type ConductorPorts, type PushGuard } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenario } from '../types.js';
import { git, world } from './repair-goals-go-to-subagents.js';

const TYPES = `const say = process.env.SIM_TYPES;
if (say === 'cut') process.kill(process.ppid, 'SIGKILL');
if (say === 'no-room' || say === 'again') { console.error('[tsc-gate] FAIL — tsc 를 «못 쟀다»'); process.exit(1); }
if (say === 'red') { console.error('src/part.ts(1,1): error TS2322: bad\\n[tsc-gate] FAIL — 타입 에러가 있다'); process.exit(1); }
`;
/** `again` = no room, and then a second push that something before the type check refuses */
type Types = 'cut' | 'no-room' | 'red' | 'green' | 'again';

async function repaired(root: string, branch: string, types: Types, during?: (push: (branch: string, file: string, text: string) => void) => void) {
  const w = await world(root, { 42: { branch } }, undefined, 0), id = 'LAND-REPAIR-42', seed = w.at('seed'), origin = w.at('origin.git'), home = w.at('home');
  git(seed, ['fetch', '-q', 'origin']); git(seed, ['checkout', '-q', '--detach', 'origin/main']); mkdirSync(join(seed, 'scripts')); writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'), TYPES);
  git(seed, ['add', '.']); git(seed, ['commit', '-qm', 'the type check']); git(seed, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  const before = w.tip(branch), policy = { ...w.policy, placement: { ...w.policy.placement, repoUrl: origin, sshArgv: ['sh', w.at('ssh')] } };
  git(origin, ['update-ref', 'refs/pull/42/head', before]);
  mkdirSync(join(home, '.bun/bin'), { recursive: true });
  // The mission's last word is the same whatever happened to its push: only the hook knows why it did not go out.
  writeFileSync(join(home, '.bun/bin/eln'), `#!/bin/sh\necho '${JSON.stringify({ status: 'done', doneReceived: true, agent: 'codex', replies: [{ done: true, text: `Repaired, tests pass. CHILD_RESULT ${id} pr=${types === 'green' ? 42 : 'none'} head=HEAD_OF_IT` }] })}' | sed "s/HEAD_OF_IT/$(cat '${w.at('made')}')/"\n`, { mode: 0o700 });
  writeFileSync(w.at('ssh'), `for cmd do :; done\nHOME='${home}' exec sh -c "$cmd"\n`);
  const created: string[][] = [], comments: string[] = [], ports = w.deps().ports as ConductorPorts, live = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never, { policy }).ports;
  const gh = ((args: string[]) => { if (args[1] === 'create') created.push(args); return { ok: true, stdout: Buffer.from(args[1] === 'create' ? 'https://github.example/o/r/pull/43\n' : '[]'), stderr: Buffer.from('') }; }) as never;
  Object.assign(ports, {
    missionAvailable: () => ({ door: 'native', why: 'sim' }), readMission: live.readMission, prComment: (_pr: number, text: string) => { comments.push(text); return true; },
    shipToHq: (input: Parameters<typeof liveShipToHq>[0]) => liveShipToHq(input, policy, w.at('hq'), gh),
    launchMission: (_host: string, batch: string, _goal: string, _mission: unknown, pr: number | null, guard: PushGuard | null) => {
      const work = join(home, 'fleet-work', batch); mkdirSync(work, { recursive: true });
      const script = missionLaunchScript({ pathEnv: `export PATH="$HOME/.bun/bin:$PATH" SIM_TYPES=${types} GIT_AUTHOR_NAME=sim GIT_AUTHOR_EMAIL=sim@example.invalid GIT_COMMITTER_NAME=sim GIT_COMMITTER_EMAIL=sim@example.invalid`, work,
        checkout: fleetMissionCheckoutScript(policy, pr, undefined, undefined), guard, command: `git remote set-url --push origin '${origin}'
          echo repaired >> src/part.py; echo 'export {};' > src/part.ts; git add . && git commit -qm repair && git rev-parse HEAD > '${w.at('made')}'
          git push origin HEAD:refs/heads/${guard?.proposal ?? branch} || echo refused
          ${types === 'again' ? `H=$(git rev-parse --absolute-git-dir)/capsule-hooks; printf '#!/bin/sh\\nexit 1\\n' > "$H/previous"; chmod +x "$H/previous"; git push origin HEAD:refs/heads/${branch} || echo refused again >> '${w.at('made')}.again'` : ''}
          echo '{"missionId":"00000000-0000-4000-8000-000000000001"}' > "$w/receipt.tmp"` });
      const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: home } });
      assert.equal(r.status, 0, r.stderr.slice(-900)); during?.(w.push);
      if (types === 'again') assert.equal(readFileSync(`${w.at('made')}.again`, 'utf8'), 'refused again\n');
      return { ok: true };
    },
  });
  // A repair of an own branch goes to a subagent first; a mission takes it when no subagent has room for code.
  await runConductorNode('execution', w.deps()); nodePlace({ ...w.deps(), policy: { ...w.policy, yield: { ...w.policy.yield, subagentCodeMax: 0 } } }); await w.harvest();
  const g = w.row(), heads = w.heads(), extra = heads.find(h => h.startsWith('fleet/proposal-42-'));
  return { status: g.status, from: /"from":"types-unmeasured"/u.test(w.log()), moved: w.tip(branch) !== before, grew: w.grew(before, branch), text: w.show(extra ?? branch, 'src/part.py').split('\n').at(-2),
    ...(extra || created.length ? { proposal: !!extra, title: created[0]?.[created[0].indexOf('--title') + 1], draft: created[0]?.includes('--draft'), pr: g.pr, comments: comments.length } : {}), log: w.log().slice(-1500) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-SHIPS-WHAT-WAITS-FOR-TYPES', title: 'A finished repair whose push only lacked its type check is fetched and pushed by HQ; one with type errors is not',
  async run(ctx) {
    const before = getTestStateRoot(); setTestStateRoot(join(ctx.universeRoot, 'test-state'));
    try {
      const at = (name: string) => join(ctx.universeRoot, name), OWN = 'fleet/part-42', short = ({ status, from, moved, text }: Awaited<ReturnType<typeof repaired>>) => [status, from, moved, text];
      const cut = await repaired(at('cut'), OWN, 'cut'), room = await repaired(at('room'), OWN, 'no-room'), red = await repaired(at('red'), OWN, 'red'), green = await repaired(at('green'), OWN, 'green');
      ctx.recorder.event('waits-for-types', { cut: short(cut), room: short(room), red: short(red), green: short(green) });
      for (const r of [cut, room]) assert.deepEqual([...short(r), r.grew], ['done', true, true, 'repaired', true], r.log);
      assert.deepEqual([red.status === 'done', red.from, red.moved], [false, false, false], red.log);
      const again = await repaired(at('again'), OWN, 'again'); assert.deepEqual([again.status === 'done', again.from, again.moved], [false, false, false], `the commit of an earlier push went out: ${again.log}`);
      assert.deepEqual(short(green), ['done', false, true, 'repaired'], green.log);
      // Somebody else's branch: HQ opens the proposal the mission would have opened, and leaves that branch alone.
      const other = await repaired(at('other'), 'OP/part-42', 'cut');
      assert.deepEqual([other.status, other.moved, other.proposal, other.text, other.title, other.draft, other.pr, other.comments], ['done', false, true, 'repaired', 'fleet proposal for #42', true, 43, 1], other.log);
      // The pull request went on while the body worked: nothing is pushed, and the goal starts again from the new head.
      const late = await repaired(at('late'), OWN, 'cut', push => push(OWN, 'src/part.py', 'somebody else\n'));
      assert.deepEqual([late.status, late.text], ['verified', 'somebody else'], late.log);
      return { ok: true as const };
    } catch (e) { return { ok: false as const, reason: 'a finished repair did not reach its pull request, or an unfit one did', diff: String(e instanceof Error ? e.message : e).slice(0, 3000) }; }
    finally { setTestStateRoot(before ?? null); }
  },
}];
