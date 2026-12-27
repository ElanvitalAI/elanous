// DIRECT-LAND-GUARD-SAYS-WHY — 12-23: the first system landing (#52024) stopped twice, and both times the train read only «graph stopped (rc=1)».
// The second stop was no fault of the PR: `git archive | tar` lost a race. tar ends at the end mark of the archive, git is still writing the
// padding behind it, dies of SIGPIPE (rc 141) and says nothing. Real: the shipped text of the node, bash, the archive, the stop line.
// Given: a `git` that archives this tree and writes on past the end mark, and a `tar` that ends there, as the one of macOS does.
import { execFileSync, spawnSync } from 'node:child_process';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { directLand, directStop } from '../../../cli/land-direct-cli.js';
import { shellQuote } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TAR = execFileSync('sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).trim();
const REPO = resolve(import.meta.dir, '../../../..'), MAIN = 'a'.repeat(40), HEAD = 'b'.repeat(40);
const node = (): string => (readGraphFile(join(REPO, 'graphs/ops/direct-land.yaml')) as { nodes: { node_id: string; input: { run: string } }[] })
  .nodes.find(n => /^fetch-main$/u.test(n.node_id))!.input.run;

function fetchMain(root: string, text: string, archive: string) {
  const bin = join(root, 'bin'), run = join(root, 'run');
  mkdirSync(bin, { recursive: true }); mkdirSync(run, { recursive: true });
  writeFileSync(join(bin, 'git'), `#!/bin/bash\ncase "$1" in rev-parse) echo ${MAIN};; archive) ${archive};; esac\n`);
  // From a pipe it takes the archive and leaves; what is written after that has no reader.
  writeFileSync(join(bin, 'tar'), `#!/bin/bash\nfor a in "$@"; do [ "$a" = -f ] && exec ${shellQuote(TAR)} "$@"; done\nhead -c 10240 > /dev/null\n`);
  for (const f of ['git', 'tar']) chmodSync(join(bin, f), 0o755);
  const r = spawnSync('bash', ['-c', text], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH ?? ''}`, OPS_RUN_DIR: run, OPS_IN_PR: '7', OPS_VISIT: '1' } as unknown as NodeJS.ProcessEnv });
  return { rc: r.status, said: r.stdout.trim().split('\n').at(-1) ?? '', guard: existsSync(join(run, 'main-src/src/land-guard/direct-land-identity.ts')) };
}
const real = `cd ${shellQuote(REPO)} && ${TAR} -cf - src/land-guard && head -c 2000000 /dev/zero`;
const lease = { record: { holder: 'hq', generation: 1 }, expired: false } as never;
const CASES: Record<string, { title: string; run(root: string): unknown }> = {
  'READER-ENDS-FIRST': { title: 'The guard of main is unpacked although tar ends before git has written the padding', run: root => {
    const text = node(), now = fetchMain(join(root, 'now'), text, real);
    const piped = fetchMain(join(root, 'piped'), text.replace(/ > "\$OPS_RUN_DIR\/main-src\.tar" && tar -x -f "\$OPS_RUN_DIR\/main-src\.tar"/u, ' | tar -x'), real);
    return (now.rc === 0 && now.guard && now.said === `MAIN ${MAIN} visit=1` && piped.rc === 3 && piped.said === 'STOP main guard modules archive') || { now, piped }; } },
  'ARCHIVE-FAILS': { title: 'An archive that git cannot make still stops the landing', run: root => {
    const x = fetchMain(root, node(), 'echo "fatal: not a valid object name" >&2; exit 128');
    return (x.rc === 3 && x.said === 'STOP main guard modules archive') || x; } },
  'SAYS-THE-STOP': { title: 'The hold names the node that stopped and its own words, whatever ran after it', run: () => {
    const row = (nodeId: string, o?: object) => ({ nodeId, ...(o ? { output: JSON.stringify(o) } : {}) });
    const nodes = [row('name-diff-base', { outcome: 'ok', rc: 0 }),
      row('batch-receipt', { outcome: 'fail', rc: 75, why: 'HOLD fast receipt invalid or stale. Reboard on current main.' }), row('incident', { outcome: 'ok', rc: 0 }), row('stopped')];
    const say = (ns: typeof nodes) => directLand({ pr: '52024', head: HEAD, reason: 'scene' }, { lease: () => lease, host: () => 'hq', run: () => ({ rc: 1, stop: directStop(ns) }) }).message;
    const got = [say(nodes), say([row('merge', { outcome: 'fail', rc: 9 })]), say([row('fetch-main', { outcome: 'denied', why: 'not allowed here' })]), say([])];
    return JSON.stringify(got) === JSON.stringify(['land direct: graph stopped at batch-receipt: HOLD fast receipt invalid or stale. Reboard on current main. (rc=1)',
      'land direct: graph stopped at merge: rc 9, no words (rc=1)', 'land direct: graph stopped at fetch-main: not allowed here (rc=1)', 'land direct: graph stopped (rc=1)']) || got; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): string | null => { const r = CASES[name]!.run(root); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `DIRECT-LAND-GUARD-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = redOf(name, join(ctx.universeRoot, name)); ctx.recorder.event('direct-land-guard', { ok: !red }); return red ? simWorldFailure('the landing guard differs', red) : { ok: true }; } }));
