// 12-31: a start command had grown past what Linux takes as one argument. The commands that save the work of a server which is taken back were next:
// about 6,200 bytes a body, all bodies in one argument, so a server with 22 bodies would have saved nothing.
// Real: the live port of the conductor, the copy script it sends and git. Given: `ssh` runs the command in this folder.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { shellQuote } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BODIES = 24, LINUX_ARGUMENT = 131_072; // not-policy: more bodies than one argument held, and the fixed limit of the Linux kernel
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAVED-COPIES-OF-A-FULL-SERVER', title: 'A full server that is taken back saves the work of every body in one connection',
  async run(ctx) {
    const at = ctx.universeRoot, work = join(at, 'work'), hop = join(at, 'ssh'), log = join(at, 'calls');
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    mkdirSync(work, { recursive: true });
    writeFileSync(hop, `#!/bin/bash\nfor cmd; do :; done\necho "\${#cmd}" >> ${shellQuote(log)}\nexec sh -c "$cmd"\n`); chmodSync(hop, 0o755);
    const bodies = Array.from({ length: BODIES }, (_, i) => ({ batch: `fc-202612310000-${1000 + i}`, goal: `FU-RECOVERY-A-GOAL-WITH-A-LONG-NAME-${i}` }));
    for (const b of bodies) {
      const tree = join(work, b.batch, 'tree'); mkdirSync(tree, { recursive: true });
      execFileSync('sh', ['-c', `git init -q -b main && echo base > a.txt && git add a.txt && git commit -qm base && echo ${b.goal} > new.txt`], { cwd: tree, env });
    }
    const base = loadFleetConductorPolicy();
    const { ports } = liveDeps({ input: { vars: { seatState: at, stateRoot: at } } } as never, { hostHoldReason: () => null,
      policy: { ...base, placement: { ...base.placement, sshArgv: [hop], scpArgv: [hop], remoteWork: work } } });
    const said = ports.saveMissions!('worker-a', bodies), lengths = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(Number) : [];
    const refs = (b: typeof bodies[number]) => { const tree = join(work, b.batch, 'tree');
      return execFileSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: tree, encoding: 'utf8' }).split('\n').filter(r => r.endsWith(`/${b.goal}`))
        .some(r => execFileSync('git', ['show', `${r}:new.txt`], { cwd: tree, encoding: 'utf8' }).trim() === b.goal); };
    const copied = said?.copies.length ?? 0, kept = bodies.filter(refs).length;
    ctx.recorder.event('saved-copies', { copied, kept, connections: lengths.length });
    return copied === BODIES && kept === BODIES && lengths.length === 1 && lengths[0]! < LINUX_ARGUMENT / 2 ? { ok: true }
      : simWorldFailure(`the work of a body was not saved: observed ${JSON.stringify({ said: said === null ? 'no answer' : { copied }, kept, of: BODIES, lengths })}`);
  },
}];
