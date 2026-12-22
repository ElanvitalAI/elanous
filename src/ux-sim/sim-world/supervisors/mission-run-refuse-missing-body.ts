// MISSION-RUN-REFUSE-MISSING-BODY (P0 · 12-22).
// S: 34 agy missions went to hosts without the agy binary or its sign-in. Each launch answered `running` with an id; where codex was
//    present the worker then moved to it on its own, on the default account's paid credits, and the mission still read `agent: agy`.
// Q: through the real CLI, does a body that cannot start end in a named refusal before an id, does a dead worker end as failed, and
//    does a replacement happen only when the caller allows it, by the brain door, never on an account that bills credits?
// REAL path: the CLI · readiness checks · the brain door and its ledger · the detached worker · the store. Fake: the vendor CLIs only.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { DEFAULT_CODEX_ACCOUNT_HOMES } from '../../../kit/resource-facts/defaults.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/MISSION-RUN-REFUSE-MISSING-BODY', status: 'exists' } as const;
const prompt = contractDocumentBlock({
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'A mission writes its output', security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'The body is missing', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Launch a synthetic mission', proof }],
});

/** One host: its own HOME, bin directory and universe. */
function host(ctx: SimWorldScenarioContext, name: string) {
  const root = join(ctx.universeRoot, name);
  const bin = join(root, 'bin');
  const ran = join(root, 'codex-ran');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(root, 'seat-state'), { recursive: true });
  const cli = async (...args: string[]) => {
    const child = spawnElanousBun(['--config-dir', root, 'mission', ...args, '--json'], {
      stateDir: root, cwd: root, stdout: 'pipe', stderr: 'pipe', env: {
        HOME: root, NODE_ENV: 'production', PATH: [bin, '/usr/bin', '/bin'].join(':'),
        ELANOUS_HQ_ROOT: root, ELANOUS_NEXUS_URL: 'file:///no-nexus', CODEX_HOME: undefined, ELANOUS_CODEX_ACCOUNT: undefined,
      },
    });
    const [rc, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    ctx.recorder.event('mission-cli', { name, args: args.slice(0, 3), rc, stdout, stderr: stderr.slice(-400) });
    return { rc, json: JSON.parse(stdout.trim().split('\n').at(-1) || '{}') as Record<string, any> };
  };
  const store = createMissionOutStore(root);
  return {
    root, store, cli,
    run: (...args: string[]) => cli('run', '--prompt', prompt, '--out', join(root, 'result.md'), ...args),
    codex(script: string) { writeFileSync(join(bin, 'codex'), `#!/bin/sh\nprintf '%s\\n' "$CODEX_HOME" >> '${ran}'\n${script}\n`, { mode: 0o755 }); },
    agyBinary() { mkdirSync(join(root, '.local/bin'), { recursive: true }); writeFileSync(join(root, '.local/bin/agy'), '#!/bin/sh\nexit 1\n', { mode: 0o755 }); },
    login(account: string) {
      const home = (DEFAULT_CODEX_ACCOUNT_HOMES[account]?.[0] ?? '~/.codex').replace(/^~/, root);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { refresh_token: 'synthetic' } }));
      return home;
    },
    ran: () => existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n') : [],
    records: () => { try { return readdirSync(join(root, 'agent-missions')).filter(f => /^[0-9a-f-]{36}\.json$/.test(f)).length; } catch { return 0; } },
    observed: () => { try { return readFileSync(join(root, 'resource-ledger/events.jsonl'), 'utf8').split('\n').filter(l => l.includes('brain-observed')).map(l => JSON.parse(l)); } catch { return []; } },
    async end(id: string) { for (let i = 0; i < 400 && store.read(id)?.status === 'running'; i++) await Bun.sleep(50); return (await cli('status', id)).json; },
  };
}
const ANSWER = 'while [ "$#" -gt 1 ]; do if [ "$1" = "--output-last-message" ]; then cat >/dev/null; echo done > "$2"; exit 0; fi; shift; done; exit 1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-RUN-REFUSE-MISSING-BODY',
  title: 'A mission whose body is missing, signed out or dead never reads as running, and nobody replaces it unasked',
  async run(ctx) {
    const no = (what: string, seen: unknown) => simWorldFailure(JSON.stringify(seen), what);

    // binary missing (grok: the CLI adds well-known bin directories, and a real codex may live there) → refused before an id, and the door's ledger on this host knows
    const bare = host(ctx, 'binary-missing');
    const missing = await bare.run('--agent', 'grok');
    if (!missing.rc || 'missionId' in missing.json || !/^binary-missing: grok/.test(missing.json.reason) || bare.records()) return no('binary-missing refusal without an id', missing);
    if (!bare.observed().some(f => f.provider === 'grok' && f.fact === 'fail' && f.class === 'unusable')) return no('the missing binary is on the door ledger', bare.observed());

    // login missing, codex ready beside it → refused, codex is not touched
    const signedOut = host(ctx, 'login-missing');
    signedOut.agyBinary(); signedOut.codex(ANSWER); signedOut.login('team');
    const login = await signedOut.run('--agent', 'agy');
    if (!login.rc || 'missionId' in login.json || !/^login-missing: agy/.test(login.json.reason) || signedOut.records() || signedOut.ran().length) return no('login-missing refusal · codex untouched', [login, signedOut.ran()]);
    if (!signedOut.observed().some(f => f.provider === 'agy' && f.fact === 'fail' && f.class === 'auth')) return no('the missing sign-in is on the door ledger', signedOut.observed());

    // the caller allows a replacement → the door names codex, on a subscription account, under its real name
    const credit = signedOut.login('default');
    const swapped = await signedOut.run('--agent', 'agy', '--allow-fallback');
    if (swapped.rc || swapped.json.body !== 'codex') return no('an allowed replacement is reported by its real name', swapped);
    const swappedEnd = await signedOut.end(swapped.json.missionId);
    const homes = signedOut.ran();
    if (swappedEnd.status !== 'done' || swappedEnd.agent !== 'codex' || swappedEnd.requestedAgent !== 'agy' || homes.length !== 1 || homes[0] === credit || homes[0] === '')
      return no('codex ran once, not on the credit account', [swappedEnd, homes]);

    // only the credit account is signed in → an unasked codex does not run at all
    const paying = host(ctx, 'credit-only');
    paying.agyBinary(); paying.codex(ANSWER); paying.login('default');
    const refused = await paying.run('--agent', 'agy', '--allow-fallback');
    if (!refused.rc || 'missionId' in refused.json || !/^no-body: /.test(refused.json.reason) || paying.ran().length) return no('no replacement on paid credits', [refused, paying.ran()]);

    // the body dies at once → failed, with no replacement
    const dying = host(ctx, 'dies-at-once');
    dying.codex('exit 7'); dying.login('team');
    const died = await dying.run('--agent', 'codex');
    const diedEnd = died.json.missionId ? await dying.end(died.json.missionId) : { status: 'failed', tried: [{ body: 'codex' }] };
    if (diedEnd.status !== 'failed' || dying.ran().length !== 1 || diedEnd.tried?.length !== 1) return no('a body that dies at once ends the mission as failed', [died, diedEnd]);

    // the worker process is gone and left `running` behind → the first reader ends it
    const gone = spawn('/usr/bin/true'); const pid = gone.pid!;
    await new Promise(done => gone.once('exit', done));
    const left = dying.store.create({ agent: 'codex', prompt: 'x', cwd: dying.root, outputPath: join(dying.root, 'o.tmp'), targetOutputPath: join(dying.root, 'o.md') });
    await dying.store.setPids(left.missionId, { workerPid: pid });
    const orphan = (await dying.cli('status', left.missionId)).json;
    if (orphan.status !== 'failed' || !/worker-never-started/.test(orphan.error) || dying.store.read(left.missionId)?.status !== 'failed') return no('a dead worker is not running', orphan);

    // healthy: the asked body starts and finishes
    const healthy = host(ctx, 'healthy');
    healthy.codex(ANSWER); healthy.login('team');
    const ok = await healthy.run('--agent', 'codex');
    if (ok.rc || ok.json.status !== 'running' || ok.json.body !== 'codex') return no('a healthy body starts', ok);
    const okEnd = await healthy.end(ok.json.missionId);
    if (okEnd.status !== 'done' || okEnd.agent !== 'codex' || 'requestedAgent' in okEnd) return no('a healthy mission completes', okEnd);
    rmSync(join(healthy.root, 'result.md'), { force: true });
    return { ok: true };
  },
}];
