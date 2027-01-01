// GOAL-SPOT-STUCK-THINK-NO-ANSWER-DD0E44-PROOF — replay the two gcp/elanous-hq-golden machines.
// The image carried an `eln` whose relay set-url command crashed in the YAML lexer before it wrote
// <state>/brain-relay/url. The preparation now writes that URL with an atomic POSIX operation,
// independent of the image CLI, before the real think door is entered.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRealWork, prepareMachine } from '../../../res-graphs/machine-prepare.js';
import { liveRelayKit, loadSpotPolicy, relayReadiness, type SpotRelayKit } from '../../../res-graphs/spot-workers.js';
import type { ReadyExit, ReadyResult } from '../../../kit/spot-ready/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RELAY = 'http://relay.sim.invalid:7777';
const HOSTS = ['spot-gcp-12290144-3c5df50a', 'spot-gcp-12290146-6df22bec'] as const;
const OLD_IMAGE_ERROR = '150 |      * @returns A generator of lexical tokens';
const FAIL_THINK = 'relay: unreachable · relay url not written on spot · ';

export function runGuest(home: string, script: string) {
  const r = spawnSync('bash', ['-s'], {
    input: script,
    encoding: 'utf8',
    env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: join(home, '.elanous'), ELANOUS_STATE_DIR_SOURCE: 'explicit', PATH: `${join(home, '.bun', 'bin')}:${process.env.PATH}`, GIT_CONFIG_NOSYSTEM: '1' },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function image(home: string): void {
  const bin = join(home, '.bun', 'bin');
  mkdirSync(bin, { recursive: true });
  // This is the reported golden-image failure: the old CLI crashes before its URL writer.
  writeFileSync(join(bin, 'eln'), `#!/bin/sh
if [ "$1" = brain ] && [ "$2" = relay ] && [ "$3" = set-url ]; then
  printf '%s\\n' '150 |      * @returns A generator of lexical tokens' '151 |     *lex(source, incomplete = false) {' '152 |     if (source) {' '153 |   ' '154 |'
  exit 1
fi
if [ "$1" = brain ] && [ "$2" = relay ] && [ "$3" = try ]; then
  f="\${ELANOUS_STATE_DIR:-\$HOME/.elanous}/brain-relay/url"
  if [ -s "$f" ]; then echo '{"ok":true}'; else echo 'relay: unreachable · relay url not written on spot · ${OLD_IMAGE_ERROR}'; fi
  exit 0
fi
exit 2
`, { mode: 0o755 });
}

function oldWriter(home: string): Promise<{ ok: boolean; detail: string }> {
  const r = runGuest(home, `export PATH="$HOME/.bun/bin:$PATH"
eln brain relay set-url '${RELAY}'`);
  return Promise.resolve({ ok: r.status === 0, detail: `${r.stderr}${r.stdout}`.trim() });
}

async function writer(home: string, host: string): Promise<{ ok: boolean; detail: string }> {
  const bin = join(home, 'fake-ssh');
  mkdirSync(bin, { recursive: true });
  const quotedHome = `'${home.replaceAll("'", "'\\''")}'`;
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh
for arg do script="$arg"; done
export HOME=${quotedHome} ELANOUS_STATE_DIR=${quotedHome}/.elanous ELANOUS_STATE_DIR_SOURCE=explicit
exec bash -c "$script"
`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path ?? ''}`;
  try {
    return await liveRelayKit(home, home, loadSpotPolicy()).writeUrl(host, RELAY);
  } finally {
    if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
  }
}

async function replay(ctxRoot: string, fixed: boolean): Promise<{ results: Array<{ host: string; exit: ReadyExit; roles: string[]; gaveUp: ReadyResult['gaveUp']; thinkCalls: number; relay: string; why: string }>; homes: string[] }> {
  const results = [] as Array<{ host: string; exit: ReadyExit; roles: string[]; gaveUp: ReadyResult['gaveUp']; thinkCalls: number; relay: string; why: string }>;
  const homes: string[] = [];
  for (const host of HOSTS) {
    const home = join(ctxRoot, fixed ? 'fixed' : 'without-fix', host);
    homes.push(home);
    mkdirSync(join(home, 'repo'), { recursive: true });
    image(home);
    const kit: SpotRelayKit = {
      hqUrl: () => ({ url: RELAY, why: 'serving' }),
      writeUrl: async () => fixed ? await writer(home, host) : await oldWriter(home),
      renew: async () => ({ ok: true, detail: 'renewed' }),
      status: async () => existsSync(join(home, '.elanous', 'brain-relay', 'url'))
        ? { ok: true, detail: 'answered' } : { ok: false, missing: 'url' as const, detail: 'relay url not written' },
    };
    const relay = await relayReadiness(kit, host);
    let thinkCalls = 0;
    const work = liveRealWork({
      hqRepo: () => join(ctxRoot, 'hq.git'), repoDir: '$HOME/repo', brain: () => 'agy', timeoutMs: 10_000,
      ssh: async (_, script) => {
        thinkCalls++;
        const result = runGuest(home, script);
        return { ...result, startMs: 0, endMs: 0 };
      },
    });
    const end = await prepareMachine(join(ctxRoot, fixed ? 'fixed-state' : 'without-fix-state'),
      { host, kind: 'spot', roles: ['gate', 'test', 'hand'] },
      {
        now: () => 0,
        steps: {
          detect: async () => null, source: async () => null, versions: async () => null, logins: async () => null,
          check: async () => null,
          // The real onboarding gate reports a relay failure through the think step; it never silently skips think.
          think: async () => {
            if (relay.relay === 'ok') return work.think(host);
            await work.think(host); // replay the old image's real relay command before the preparation records its no-answer.
            return `${FAIL_THINK}${relay.why}`;
          },
          commit: async () => null, store: async () => null, register: async () => null,
        },
        repair: async () => {},
        record: () => {},
      });
    results.push({ host, exit: end.exit, roles: end.roles, gaveUp: end.gaveUp, thinkCalls, relay: relay.relay, why: `${relay.why} · ${end.why}` });
  }
  return { results, homes };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-STUCK-THINK-NO-ANSWER-DD0E44-PROOF',
  title: 'Both gcp/elanous-hq-golden machines write the relay URL before think',
  async run(ctx) {
    const root = ctx.universeRoot;
    const fixed = await replay(join(root, 'fixed-run'), true);
    const without = await replay(join(root, 'without-fix-run'), false);
    const wrong: string[] = [];
    const check = (name: string, ok: boolean, got: unknown) => { if (!ok) wrong.push(`${name}: ${JSON.stringify(got)}`); };
    check('both fixed machines ready', fixed.results.every(r => r.exit === 'ready' && r.roles.includes('hand') && r.gaveUp.length === 0), fixed.results);
    check('fixed relay readiness', fixed.results.every(r => r.relay === 'ok'), fixed.results.map(r => r.relay));
    check('fixed think was entered', fixed.results.every(r => r.thinkCalls === 1), fixed.results.map(r => r.thinkCalls));
    check('old machines reproduce no-answer', without.results.every(r => r.exit === 'limited' && r.relay === 'unreachable' && r.gaveUp[0]?.step === 'think' && r.gaveUp[0]?.code === 'no-answer'), without.results);
    check('old output names the image crash', without.results.every(r => r.why.includes('relay url not written') && r.why.includes(OLD_IMAGE_ERROR)), without.results.map(r => r.why));
    check('old think was not skipped', without.results.every(r => r.thinkCalls === 2), without.results.map(r => r.thinkCalls));
    for (const home of fixed.homes) {
      const state = join(home, '.elanous', 'brain-relay', 'url');
      check(`${home} URL only`, existsSync(state) && readdirSync(join(home, '.elanous', 'brain-relay')).join() === 'url' && readFileSync(state, 'utf8') === `${RELAY}\n`, readdirSync(home, { recursive: true }));
      check(`${home} no login or key`, !readdirSync(home, { recursive: true }).some(x => /(?:\.npmrc|\.netrc|credentials|authorized_keys|id_(?:rsa|ed25519|ecdsa)|\.pem|\.key)$/u.test(String(x))), readdirSync(home, { recursive: true }));
    }
    ctx.recorder.event('spot.think.recovery', { fixed: fixed.results, withoutFix: without.results, reported: HOSTS });
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: fixed.results.filter(r => r.exit === 'ready').length, hints: 0, calls: fixed.results.reduce((n, r) => n + r.thinkCalls, 0), timeMs: 0 });
    return wrong.length ? simWorldFailure(`judged wrongly: ${wrong.join(' | ')}`, wrong.join('\n')) : { ok: true };
  },
}];
