// MAIN-PROTECT-LAND-STAMP — proof scene: the gh door (kit/gh-proxy/door.ts) with the live gh-governor policy and a fake real gh.
//   core C1  a land-train actor's `pr merge --match-head-commit <sha>` → the stamp status write reaches gh BEFORE the merge
//   core C2  a hand's commit-statuses call (any token with «statuses» · fail-closed) → refused (rc 1) · gh never called
//   edge E1  a hand's own `pr merge` → no stamp (the merge alone · main protection then refuses it on GitHub)
//   edge E2  the stamp write fails → the merge still runs (fail-open before protection) and the FAILED line is printed
//   edge E3  the gh gateway (git-fs/gh-cli.ts · sync and async) takes the same decision: `pr merge -R o/r <N>` (flags first) stamps ·
//            bypass forms of a hand's stamp write (`-F=context=` upper case · `@file` · `statuses/<sha>/?x=1`) are refused
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { runGhCliWithResult, runGhCliWithResultAsync } from '../../../git-fs/gh-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-PROTECT-LAND-STAMP',
  title: 'Only the land train stamps elanous/land-train, right before its own merge',
  async run(ctx) {
    const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
    const stamp = policy.landTrainStamp;
    if (!stamp) return simWorldFailure('gh-governor.yaml has no land_train_stamp block', 'policy');
    const log = join(ctx.universeRoot, 'gh.log');
    const failFlag = join(ctx.universeRoot, 'fail-stamp');
    const gh = join(ctx.universeRoot, 'gh');
    writeFileSync(gh, `#!/bin/sh\necho "$*" >> '${log}'\nif [ "$1" = api ] && [ -f '${failFlag}' ]; then echo 'HTTP 502' >&2; exit 1; fi\nexit 0\n`);
    chmodSync(gh, 0o755);
    const gov = (actor: string): GovernorDeps => ({ stateRoot: join(ctx.universeRoot, 'state'), now: () => Date.now(), seat: 'OP', actor, policy });
    const call = async (actor: string, args: string[]) => {
      writeFileSync(log, '');
      let err = '';
      const rc = await runGhDoor(args, {
        env: { ...process.env, PATH: process.env.PATH ?? '', ELN_GH_REAL: gh }, governor: gov(actor), policy: null, local: null,
        io: { stdoutIsTTY: false, out: () => {}, err: b => { err += b.toString('utf8'); } },
      });
      const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
      ctx.recorder.event('gh-door', { actor, cmd: args.slice(0, 2).join(' '), rc, calls: lines.length, stamp: /land-train-stamp\] (ok|FAILED)/.exec(err)?.[1] ?? null });
      return { rc, lines, err };
    };
    const merge = ['pr', 'merge', '47878', '--squash', '--match-head-commit', HEAD];
    const train = policy.lanes.find(l => l.name === stamp.lanes[0])!.actors[0]!;

    const c1 = await call(train, merge);
    if (c1.rc !== 0 || c1.lines.length !== 2 || !c1.lines[0]!.includes(`statuses/${HEAD}`) || !c1.lines[0]!.includes(`context=${stamp.context}`) || !c1.lines[1]!.startsWith('pr merge')) {
      return simWorldFailure('C1 train merge must stamp then merge', JSON.stringify(c1));
    }
    const c2 = await call('pane:hand-1', ['api', '-X', 'POST', `repos/o/r/statuses/${HEAD}`, '-f', 'state=success', '-f', `context=${stamp.context}`]);
    if (c2.rc !== 1 || c2.lines.length !== 0 || !c2.err.includes('refused')) return simWorldFailure('C2 hand stamp write must be refused before gh', JSON.stringify(c2));
    const e1 = await call('pane:hand-1', merge);
    if (e1.rc !== 0 || e1.lines.length !== 1 || !e1.lines[0]!.startsWith('pr merge')) return simWorldFailure('E1 hand merge must not stamp', JSON.stringify(e1));
    writeFileSync(failFlag, '1');
    const e2 = await call(train, merge);
    if (e2.rc !== 0 || e2.lines.length !== 2 || !e2.err.includes('[land-train-stamp] FAILED')) return simWorldFailure('E2 failed stamp must not block the merge and must be reported', JSON.stringify(e2));

    // E3 — the gateway (live governor: actor from ELANOUS_ACTOR · state under this universe).
    rmSync(failFlag, { force: true });
    const saved = { actor: process.env.ELANOUS_ACTOR, state: process.env.ELANOUS_STATE_DIR, path: process.env.PATH };
    try {
      process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'gw-state');
      process.env.PATH = `${ctx.universeRoot}:${saved.path ?? ''}`;
      const gw = async (actor: string, args: string[], async_: boolean) => {
        process.env.ELANOUS_ACTOR = actor;
        writeFileSync(log, '');
        const r = async_ ? await runGhCliWithResultAsync(args) : runGhCliWithResult(args, { bin: gh });
        const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
        const err = r.stderr.toString('utf8');
        ctx.recorder.event('gh-gateway', { actor, async: async_, cmd: args.slice(0, 2).join(' '), rc: r.exitCode, calls: lines.length, stamp: /land-train-stamp\] (ok|FAILED)/.exec(err)?.[1] ?? null });
        return { rc: r.exitCode, lines, err };
      };
      const flagsFirst = ['pr', 'merge', '-R', 'o/r', '47878', '--squash', `--match-head-commit=${HEAD}`];
      for (const async_ of [false, true]) {
        const g1 = await gw('op-land-chain', flagsFirst, async_);
        if (g1.rc !== 0 || g1.lines.length !== 2 || !g1.lines[0]!.includes(`repos/o/r/statuses/${HEAD}`) || !g1.lines[1]!.startsWith('pr merge')) {
          return simWorldFailure(`E3 gateway(${async_ ? 'async' : 'sync'}) train merge with flags first must stamp then merge`, JSON.stringify(g1));
        }
      }
      const bypass: string[][] = [
        ['api', `repos/o/r/statuses/${HEAD}/?x=1`, '-F=context=ELANOUS/LAND-TRAIN', '-f', 'state=success'],
        ['api', `/repos/O/R/statuses/${HEAD}`, '-F', 'context=@ctx.txt'],
        ['api', `https://api.github.com/repos/o/r/statuses/${HEAD}#x`, '--raw-field=context= elanous/land-train'],
        ['api', `repos/o/r/statuses/${HEAD}`, '--input', '-'],
        ['api', `repos/o/r/commits/../statuses/${HEAD}`, '-sf', 'context=elanous/land-train'],
        ['api', `repos/o/r/statuse%73/${HEAD}?%`, '-f', 'state=success', '-f', 'context=elanous/land-train'],
      ];
      for (const [i, args] of bypass.entries()) {
        for (const async_ of [false, true]) {
          const g2 = await gw('pane:hand-1', args, async_);
          if (g2.rc !== 1 || g2.lines.length !== 0 || !g2.err.includes('refused')) return simWorldFailure(`E3 bypass form ${i} must be refused (${async_ ? 'async' : 'sync'})`, JSON.stringify(g2));
        }
      }
    } finally {
      for (const [k, v] of [['ELANOUS_ACTOR', saved.actor], ['ELANOUS_STATE_DIR', saved.state], ['PATH', saved.path]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    return { ok: true };
  },
}];
