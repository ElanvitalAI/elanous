// UNION-HARVESTS-AT-HQ — a union member ends with a commit on its server, and HQ takes it from there.
// Fake device = the bodies, their brain and the ssh hop. Real code = runUnionImplementation, captainCodeStart, the fleet's harvest and the push of HQ,
// between real git repositories: one per server, one for HQ and one bare remote.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { captainCodeStart, sliceLeft, sliceToHq } from '../../../kit/elan-organ/captain-code.js';
import type { LiveUnit } from '../../../kit/elan-organ/live.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOSTS = ['alpha', 'beta', 'gamma', 'delta'], MAKERS = ['one', 'two', 'three'];
const units: LiveUnit[] = [{ id: 'look', role: 'research', goal: 'look' }, ...MAKERS.map((id, i) => ({ id, role: 'make', goal: id, host: HOSTS[i] })), { id: 'check', role: 'verify', goal: 'check' }, { id: 'check2', role: 'verify', goal: 'check2' }, { id: 'read', role: 'review', goal: 'read' }, { id: 'read2', role: 'review', goal: 'read2' }];
const git = (cwd: string, args: readonly string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** `gone` = this server disappears after its body committed and before HQ came for the branch.
 *  `refused` = the push of HQ refuses the first try of this slice; its server is well.
 *  `dies` = the first body of this slice commits its part and is killed. It writes more on its own branch while the next body works.
 *  `writes` = the file that part is in · `poses` = the next body hands in the branch of the dead one · `had` = slices with a commit from an earlier union. */
export async function captureUnion(root: string, gone?: string, refused?: string, dies?: { slice: string; writes?: string; poses?: boolean }, had?: string) {
  const posts: { id: string; goal: string; head: string; repo: string; localMain: string }[] = [];
  const origin = join(root, 'origin.git'), hq = join(root, 'hq'), ran: Record<string, string[]> = {}, order: string[] = [];
  mkdirSync(hq, { recursive: true });
  git(root, ['init', '-q', '--bare', '-b', 'main', origin]); git(root, ['clone', '-q', origin, hq]);
  writeFileSync(join(hq, 'base.txt'), 'base\n'); git(hq, ['add', '.']); git(hq, ['commit', '-qm', 'base']); git(hq, ['push', '-q', 'origin', 'HEAD:main']);
  git(hq, ['checkout', '-qb', 'OP/union-sim']);
  const base = git(hq, ['rev-parse', 'HEAD']).trim();
  for (const h of HOSTS) { // no login: the way of a server to the remote is shut
    mkdirSync(join(root, h)); git(root, ['clone', '-q', origin, join(root, h, 'fleet-repo')]); git(join(root, h, 'fleet-repo'), ['remote', 'set-url', '--push', 'origin', join(root, 'no-login')]);
  }
  // Advance origin after the servers have cloned, leaving their local main stale.
  const upstream = join(root, 'upstream'); git(root, ['clone', '-q', origin, upstream]);
  writeFileSync(join(upstream, 'upstream-only.txt'), 'outside union\n'); git(upstream, ['add', '.']);
  git(upstream, ['commit', '-qm', 'advance main']); git(upstream, ['push', '-q', 'origin', 'HEAD:main']); git(hq, ['fetch', '-q', 'origin']);
  const once = join(root, 'refused-once');
  if (refused) writeFileSync(join(origin, 'hooks', 'pre-receive'), `#!/bin/sh\nwhile read -r old new ref; do case "$ref" in *-unit-*) if [ ! -e "${once}" ] && [ "$(git log -1 --format=%s "$new")" = "slice ${refused}" ]; then touch "${once}"; echo "the check says no" >&2; exit 1; fi ;; esac; done\n`, { mode: 0o700 });
  const hop = join(root, 'hop');
  writeFileSync(hop, `#!/bin/sh\nfor cmd do host=$at; at=$cmd; done\ncd "${root}/$host" 2>/dev/null || { echo "ssh: connect to host $host: No route to host" >&2; exit 255; }\nexec sh -c "$cmd"\n`, { mode: 0o700 });
  const shipped = loadFleetConductorPolicy(), policy = { ...shipped, placement: { ...shipped.placement, remoteRepo: 'fleet-repo' }, ship: { ...shipped.ship, gitSsh: hop } };
  let work = units, old: { repo: string; branch: string } | undefined; const starts: Record<string, (string | undefined)[]> = {};
  if (had) { // an earlier union made this slice; main has moved since
    git(hq, ['checkout', '-q', '--detach', base]); writeFileSync(join(hq, `${had}.txt`), 'made before\n'); git(hq, ['add', '.']); git(hq, ['commit', '-qm', `slice ${had}`]);
    const made = git(hq, ['rev-parse', 'HEAD']).trim(); git(hq, ['push', '-q', 'origin', `${made}:refs/heads/OP/earlier-unit-${had}`]);
    git(hq, ['checkout', '-q', 'main']); writeFileSync(join(hq, 'moved.txt'), 'moved\n'); git(hq, ['add', '.']); git(hq, ['commit', '-qm', 'main moved']); git(hq, ['push', '-q', 'origin', 'main']);
    git(hq, ['fetch', '-q', 'origin']); work = units.map(u => u.id === had ? { ...u, start: made } : u);
  }
  let prs = 0;
  let serial = 0, asked = 0, at = Date.now();
  // After the refusal the other servers are full for a while, so the server of the refused slice is the only one with room.
  const onlyBeta = () => existsSync(once) && ran.two?.length === 1 && ++asked < 12;
  const start = captainCodeStart(async () => { throw Error('unexpected local body'); }, { code: () => true, source: () => ({ branch: 'OP/union-sim', base }), localHost: 'captain', git: args => git(hq, args), sleep: async () => {},
    harvest: await sliceToHq(hq, policy), left: await sliceLeft(hq, policy), room: () => ({ slots: Object.fromEntries(HOSTS.map(h => [h, h !== 'beta' && onlyBeta() ? 0 : 8])), skipped: [] }), remote: { leaseMs: 1, ready: async () => true, async run(host, unit) {
      const id = unit.goal.split('\n')[0]!, repo = join(root, host, 'fleet-repo'), from = unit.base!, file = `${id}.txt`;
      (ran[id] ??= []).push(host); (starts[id] ??= []).push(unit.start && git(origin, ['log', '-1', '--format=%s', unit.start]).trim()); order.push(`${id}@${host}`);
      git(repo, ['fetch', '-q', '--no-tags', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
      git(repo, ['checkout', '-q', '--detach', unit.start ?? from]);
      if (id.startsWith('check') || id.startsWith('read')) posts.push({ id, goal: unit.goal, head: from, repo, localMain: git(repo, ['rev-parse', 'main']).trim() });
      const dying = dies?.slice === id && !old, name = dying ? dies.writes ?? file : unit.start ? `${id}-rest.txt` : file;
      const write = (at: string, f: string, say: string) => { mkdirSync(dirname(join(at, f)), { recursive: true }); writeFileSync(join(at, f), `${id} by ${host}\n`); git(at, ['add', f]); git(at, ['commit', '-qm', say]); };
      write(repo, name, unit.start ? `rest ${id}` : `slice ${id}`);
      if (dying) {
        old = { repo, branch: unit.branch! }; git(repo, ['update-ref', `refs/heads/${unit.branch}`, 'HEAD']);
        return { state: 'finished', envelope: { id: unit.id!, goal: unit.goal, lane: '', workerId: null, left: [], state: 'failed', summary: 'worker batch exited 137 without a valid receipt' } } as never;
      }
      const mine = git(repo, ['rev-parse', 'HEAD']).trim();
      if (old && dies?.slice === id) { // the dead one was not dead
        git(old.repo, ['checkout', '-q', '--detach', old.branch]); write(old.repo, 'late.txt', `late ${id}`); git(old.repo, ['update-ref', `refs/heads/${old.branch}`, 'HEAD']); git(repo, ['checkout', '-q', '--detach', mine]);
      }
      const head = git(repo, ['rev-parse', 'HEAD']).trim(); git(repo, ['update-ref', `refs/heads/${unit.branch}`, head]);
      if (host === gone) renameSync(join(root, host), join(root, `${host}-gone`));
      const by = id.startsWith('read') ? 'review-body' : 'make-body';
      return { state: 'finished', envelope: { id: unit.id!, goal: unit.goal, lane: '', workerId: `body-${++serial}`, left: [], state: 'done', summary: 'done', pid: serial, measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 1, source: 'synthetic' },
        answeredBy: [{ provider: by, model: 'sim' }], selectedBrain: { name: 'sim', model: 'sim', provider: by, billing: 'subscription' },
        code: { kind: 'CODE', branch: old && dies?.poses && dies.slice === id ? old.branch : unit.branch!, base: from, head, files: git(repo, ['diff', '--name-only', from, head]).trim().split('\n'), tests: { head, command: 'bun test part.test.ts', exitCode: 0, receipt: 'PASS' } } } } as never;
    } } });
  const result = await runUnionImplementation(join(root, 'state'), 'fixture-cell', 'A small change', { git: args => git(hq, args), start, hosts: () => HOSTS, decompose: async () => work,
    brain: role => ({ family: role === 'review' ? 'review-body' : 'make-body', route: `sim-${role}`, model: 'sim' } as ElanBrain),
    door: { async open(_need, _brain, launch) { const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; }, release() {} },
    accept: async (pr, head) => ({ pr, head, url: `https://example.invalid/repo/pull/${pr}`, mergeSha: head, checks: 'synthetic', landed: true }), pr: async () => { prs++; return 42; }, autopsy: async () => 'recover', clock: { now: () => at, wait: async ms => { at += ms; await Bun.sleep(1); } } }, 'sim-run');
  return { result, posts, remoteBase: git(hq, ['rev-parse', 'origin/main']).trim(), staleBase: base };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-UNION-REVIEW-COMPARES-TO-FIXED-BASE-C1-1', title: 'C1-1: endpoints', async run({ universeRoot }) {
  try {
    const fixture = await captureUnion(join(universeRoot, 'union'));
    if (!fixture.result.ok) return simWorldFailure('fixture: union failed', String(fixture.result.failure));
    if (fixture.posts.length !== 4 || fixture.posts.filter(p => p.id.startsWith('read')).length !== 2 || fixture.posts.filter(p => p.id.startsWith('check')).length !== 2) return simWorldFailure('fixture: missing review or verify', JSON.stringify(fixture.posts));
    const gitAt = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args], {encoding:'utf8'}).trim();
    for (const p of fixture.posts) {
      const mergeBase = gitAt(p.repo, 'merge-base', fixture.remoteBase, p.head);
      const expected = gitAt(p.repo, 'diff', '--name-only', mergeBase, p.head).split('\n').filter(Boolean).sort();
      if (p.localMain !== fixture.staleBase || fixture.remoteBase === fixture.staleBase || expected.length < 2 || expected.includes('upstream-only.txt')) return simWorldFailure('fixture: stale main or multiple changes absent', JSON.stringify({p, expected, mergeBase}));
      const mode: string = 'endpoints';
      if (mode === 'endpoints') {
        if (!p.goal.includes(`merge-base ${mergeBase}`) || !p.goal.includes(`combined head ${p.head}`) || !p.goal.includes(`git diff ${mergeBase}..${p.head}`)) return simWorldFailure('C1-1: endpoints', p.goal);
      } else if (mode === 'files') {
        const match = p.goal.match(/Changed files \((\d+)\): ([^\n]*?)\.(?:\s|$)/u);
        const actual = match && match[2] !== 'none' ? match[2]!.split(', ').sort() : [];
        if (!match || Number(match[1]) !== expected.length || JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('C1-1: files', JSON.stringify({goal:p.goal, expected, actual}));
      } else if (mode === 'command-both' || p.id.startsWith('read')) {
        const match = p.goal.match(/run `git diff ([^`]+)`/u);
        if (!match || !/^[A-Za-z0-9.~^/-]+\.\.[A-Za-z0-9.~^/-]+$/u.test(match[1]!)) return simWorldFailure('C1-1: command missing', p.goal);
        const command = match[1]!; gitAt(p.repo, 'diff', command);
        const actual = gitAt(p.repo, 'diff', '--name-only', command).split('\n').filter(Boolean).sort();
        if (command !== `${mergeBase}..${p.head}` || JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('C1-1: command', JSON.stringify({command, expected, actual}));
        if (mode === 'command-review') {
          const files = p.goal.match(/Changed files \((\d+)\): ([^\n]*?)\.(?:\s|$)/u);
          const listed = files && files[2] !== 'none' ? files[2]!.split(', ').sort() : [];
          if (!files || Number(files[1]) !== expected.length || JSON.stringify(listed) !== JSON.stringify(expected)) return simWorldFailure('C1-1: reviewer file list', JSON.stringify({listed, expected}));
        }
      }
    }
    return {ok:true as const};
  } catch (error) { return simWorldFailure('C1-1: execution', String(error instanceof Error ? error.stack : error)); }
} }];
