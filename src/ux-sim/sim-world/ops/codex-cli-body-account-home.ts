// CODEX-CLI-BODY-ACCOUNT-HOME scene 1: an account picked for a hand host reaches the codex CLI child as its CODEX_HOME.
// Every case is observed at the spawn boundary of a real entry point (the child's env as the CLI would receive it):
//   a) `eln mission run --agent codex` worker (codex exec --approve-for-me) · ELANOUS_CODEX_ACCOUNT=team on a host holding default
//      (~/.codex) and team logins · live pack ⊕ resource facts → CODEX_HOME = the team home
//   b) the same worker with no pin → the lowest-pace logged-in account (never silently the host default)
//   c) the worker pinned to an account with no login on this host (third) → the lowest-pace logged-in account, the reason says so
//   d) the worker on a host with no codex login → env unchanged (the CLI default) with the reason
//   e) parent → detached worker: the worker env drops ELANOUS_CODEX_ACCOUNT · the parent pin travels as the kept CODEX_HOME
//   f) agent-mission codex structured body (`codex exec` via runCodexExec · the followUp path) pinned team → CODEX_HOME = the team home
//   g) agent-mission codex body PTY pinned team → the PTY child env CODEX_HOME = the team home
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { pinCodexWorkerHome, type LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { createMissionOutStore, createProcessAgentRunner } from '../../../agent-mission/mission-out.js';
import { codexBackend, runAgentMission } from '../../../agent-mission/driver.js';
import { runCodexExec } from '../../../agent-mission/codex-exec.js';
import type { SimWorldScenario } from '../types.js';

const login = (home: string, id: string): void => {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'auth.json'), JSON.stringify({ tokens: { account_id: id, access_token: 'synthetic', refresh_token: 'synthetic' } }));
};
type Seen = { args: readonly string[]; home: string | undefined; account: string | undefined };
type Env = Record<string, string | undefined>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-CLI-BODY-ACCOUNT-HOME',
  title: 'A codex CLI child runs on the CODEX_HOME of the account picked for it',
  async run(ctx) {
    const root = ctx.universeRoot;
    const host = join(root, 'host-home');
    const team = join(host, '.codex-new');
    const dflt = join(host, '.codex');
    login(dflt, 'acct-default');
    login(team, 'acct-team');
    const ports = (paces: Record<string, number | null>, logins = true): LiveCodexHomePorts => ({
      accounts: () => [{ account: 'team', homes: ['~/.codex-new'] }, { account: 'third', homes: ['~/.codex-third'] }, { account: 'default', homes: [] }],
      pace: () => Object.fromEntries(Object.entries(paces).map(([k, pace]) => [`openai-codex:${k}`, { pace }])),
      hasLogin: (h) => logins && (h === dflt || h === team),
      home: () => host,
    });
    let n = 0;
    // the real mission worker runner · the child env at its spawn boundary
    const worker = async (baseEnv: Env, p?: LiveCodexHomePorts): Promise<Seen | null> => {
      const missions = join(root, `missions-${++n}`);
      const store = createMissionOutStore(missions, { id: () => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}` });
      const record = store.create({ agent: 'codex', prompt: 'work', cwd: root, outputPath: join(root, `r${n}.tmp`), targetOutputPath: join(root, `r${n}.md`) });
      let seen: Seen | null = null;
      const fakeSpawn = ((_command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
        seen = { args, home: options.env?.CODEX_HOME, account: options.env?.ELANOUS_CODEX_ACCOUNT };
        const child = Object.assign(new EventEmitter(), { pid: 1, stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
        queueMicrotask(() => child.emit('close', 0));
        return child;
      }) as unknown as typeof spawn;
      try { await createProcessAgentRunner(missions, fakeSpawn, { PATH: process.env.PATH, ...baseEnv }, p)(record, 'prompt'); } catch { /* the env is what is observed */ }
      return seen;
    };

    // a) live: the canonical pack (graphs/policies/llm) ⊕ no overlay → the resource-facts home of team
    const saved = { pack: process.env.LLM_ACCOUNT_POLICY_PACK, overlay: process.env.LLM_ACCOUNT_POLICY_OVERLAY };
    process.env.LLM_ACCOUNT_POLICY_PACK = resolve(import.meta.dir, '../../../../graphs/policies/llm');
    process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(root, 'no-overlay.yaml');
    resetLlmAccountPackCache();
    let a: Seen | null = null;
    try { a = await worker({ HOME: host, ELANOUS_CODEX_ACCOUNT: 'team' }); } finally {
      for (const [k, v] of [['LLM_ACCOUNT_POLICY_PACK', saved.pack], ['LLM_ACCOUNT_POLICY_OVERLAY', saved.overlay]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      resetLlmAccountPackCache();
    }
    const b = await worker({ HOME: host }, ports({ default: 1.6, team: 0.4 }));
    const c = await worker({ HOME: host, ELANOUS_CODEX_ACCOUNT: 'third' }, ports({ default: 0.2, team: 0.9 }));
    const d = await worker({ HOME: host, ELANOUS_CODEX_ACCOUNT: 'team' }, ports({}, false));
    // e) parent → worker: the worker env as the parent builds it (no ELANOUS_CODEX_ACCOUNT) · the pin travels as CODEX_HOME
    const workerEnv: Env = { HOME: host };
    const ePin = pinCodexWorkerHome(workerEnv, { HOME: host, ELANOUS_CODEX_ACCOUNT: 'team' }, ports({ default: 0.1, team: 2 }));
    const e = await worker(workerEnv, ports({ default: 0.1, team: 2 }));

    // f) · g) agent-mission codex body · live: the driver's process env carries the pin (HOME = this host's home) · canonical pack
    const errs: string[] = [];
    const body = async (headless: boolean): Promise<string | undefined> => {
      const workdir = join(root, headless ? 'body-headless' : 'body-pty');
      mkdirSync(workdir, { recursive: true });
      let home: string | undefined;
      try {
        await runAgentMission({ mission: 'Write the document', workdir, agent: codexBackend,
          evidence: { kind: 'doc', dirRel: '.', glob: /result\.txt$/ }, memory: false, enhance: false, resources: 'off',
          screensDir: join(workdir, 'screens'), ...(headless ? { followUp: 'Confirm the document' } : {}) }, {
          startPty: ((opts: { env?: Env }) => { home = opts.env?.CODEX_HOME; throw new Error('scene: PTY env observed'); }) as never,
          runCodexExec: (options) => runCodexExec({ ...options, spawn: (_command, _args, opts) => {
            home = (opts.env as Env).CODEX_HOME;
            const child = new EventEmitter() as ChildProcessWithoutNullStreams;
            const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
            Object.assign(child, { stdin, stdout, stderr, kill: () => true });
            stdin.on('finish', () => { writeFileSync(join(workdir, 'result.txt'), 'document'); stdout.write('{"type":"thread.started","thread_id":"t"}\n{"type":"turn.completed"}\n'); child.emit('close', 0); });
            stdin.resume();
            return child;
          } }),
        });
      } catch (err) { errs.push(String(err).slice(0, 300)); }
      return home;
    };
    const envKeys = ['HOME', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_CODEX_ACCOUNT_HOME', 'CODEX_HOME', 'LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY'] as const;
    const before = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    let f: string | undefined; let g: string | undefined;
    try {
      delete process.env.CODEX_HOME; delete process.env.ELANOUS_CODEX_ACCOUNT_HOME;
      Object.assign(process.env, { HOME: host, ELANOUS_CODEX_ACCOUNT: 'team', LLM_ACCOUNT_POLICY_PACK: resolve(import.meta.dir, '../../../../graphs/policies/llm'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'no-overlay.yaml') });
      resetLlmAccountPackCache();
      f = await body(true);
      g = await body(false);
    } finally {
      for (const k of envKeys) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; }
      resetLlmAccountPackCache();
    }
    ctx.recorder.event('codex-cli-home.picks', { a, b, c, d, ePin, e, f, g, errs });
    const checks: Array<[string, boolean]> = [
      ['a: pinned team → mission worker codex exec --approve-for-me on the team home (live pack ⊕ resource facts)',
        !!a && a.args.includes('--approve-for-me') && a.home === team && a.account === 'team'],
      ['b: no pin → worker child on the lowest pace logged-in account (team), not the host default', b?.home === team && b.account === 'team'],
      ['c: pinned third without a login here → worker child on the lowest pace account (default)', c?.home === dflt && c.account === 'default'],
      ['d: no codex login on the host → worker child env has no CODEX_HOME', !!d && d.home === undefined],
      ['e: parent pin team → detached worker (pin dropped) still runs team', ePin?.source === 'pinned' && workerEnv.ELANOUS_CODEX_ACCOUNT === undefined && e?.home === team],
      ['f: agent-mission codex structured body pinned team → codex exec CODEX_HOME = team home', f === team],
      ['g: agent-mission codex PTY body pinned team → PTY child CODEX_HOME = team home', g === team],
    ];
    for (const [name, pass] of checks) {
      ctx.recorder.step(name);
      if (!pass) return { ok: false, reason: name, diff: `${name}: expected true, observed false` };
    }
    return { ok: true };
  },
}];
