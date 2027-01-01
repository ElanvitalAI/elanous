// HAND-SPAWN-CLI sim — the live code path (spawnHand / stopHand) over fake ssh · els · registry · federation · ledger.
// Expectations are independent literals (seat names, paths, refusal words) — never rebuilt from the product's own helpers.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  codexAccountCandidates, federationWithHand, federationWithoutHand, handsModelsFrom, hostCap, launchScript, loadHandSpawnPolicy, loadHandsModels, nextHandName,
  parseHandSpawnPolicy, resolveModel,
} from './index.js';
import { spawnHand, stopHand, type PaneRow, type RunResult, type SpawnDeps, type WorkRow } from './live.js';
import { holdCanaryProbe } from '../../worker/canary-probe-hold.js';
import { summarizeReleaseForHandStop } from '../hand-release/live.js';
import { releaseHand, type HandReleaseDeps, type HandReleasePolicy } from '../hand-release/index.js';
import { parse } from 'yaml';

test('direct hand spawn refuses a host under a canary probe hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-canary-hold-'));
  const w = world({ probe: { codex: codexOk } });
  const release = holdCanaryProbe(root, 'mbp', Date.now() + 60_000);
  try {
    const result = await spawnHand({ host: 'mbp', model: 'luna', claimWaitMin: 0 }, policy, hands,
      { ...w.deps, healthRoot: root }, () => '', () => 'true');
    expect(result.outcome).toBe('refused');
    expect(result.line).toContain('canary probe hold');
    expect(w.calls.some(call => call[1] === 'new')).toBe(false);
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});

const live = loadHandSpawnPolicy();
// The codex CLI is off the live hand list (12-02 21:1x); the codex launch path is still code — these sims re-list it for luna · terra.
const policy = { ...live, models: { ...live.models, luna: { ...live.models.luna!, runtimes: ['eln', 'codex'] as const }, terra: { ...live.models.terra!, runtimes: ['eln', 'codex'] as const } } };
const hands = handsModelsFrom({
  models: { luna: { provider: 'openai-codex', model: 'gpt-6-luna' }, terra: { provider: 'openai-codex', model: 'gpt-6.1-terra' }, glm: { provider: 'glm', model: 'glm-5.3' } },
  claude_code: { launch: { command: 'claude', args: ['--dangerously-skip-permissions'], model: 'opus' } },
});

const FED = `# federation.yaml (sim)
version: 1
root: ~/elanous-hq
hosts:
  mbp:
    ssh: mbp
  minim5:            # second host
    ssh: minim5
seats:
  HAND-L1:
    runtime: codex
    model: gpt-6-luna
    host: minim5
spaces:
  HND:
    seats:
      - HAND-L1   # first luna
`;

interface Probe { shellKeyEnv?: string[]; cores?: number; memMb?: number; cliVersion?: string; claude?: Record<string, unknown>; codex?: Record<string, unknown>; agy?: Record<string, unknown> }
const probeLine = (p: Probe) => `HANDSPAWN-PROBE ${JSON.stringify({ platform: 'darwin', home: '/Users/u', cores: p.cores ?? 18, memMb: p.memMb ?? 131072, eln: true, shellKeyEnv: p.shellKeyEnv ?? [], ...p })}`;
const codexOk = { bin: true, version: 'codex-cli 0.173.0', accounts: { team: { home: true, tokens: true, apiKey: false }, third: { home: true, tokens: true, apiKey: false }, default: { home: true, tokens: true, apiKey: false } } };
const claudeOk = { bin: true, loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: null, settingsKeyEnv: [], apiKeyHelper: false };

interface World {
  probe: Probe;
  elsNew?: RunResult[];
  gate?: string;
  screen?: string | null;
  screenClassOf?: string | null;
  panes?: PaneRow[] | null;
  lintAfter?: (text: string) => { level: string; message: string }[];
  claimAfterMs?: number;
  supplyFails?: boolean;
}

function world(w: World) {
  const calls: string[][] = []; const sleeps: number[] = []; const logs: string[] = []; let lastSeat = '';
  let reg: Array<{ address: string; host?: string; target?: string; runtime?: string; optIn?: boolean; aliases?: string[] }> = [
    { address: 'HAND-L1', host: 'minim5', target: 'els:w9/t9/p9', runtime: 'codex', optIn: false },
    { address: 'HAND-OLD', aliases: ['HAND-L9'] },
  ];
  let fed = FED; let clock = 1_000_000; const elsQueue = [...(w.elsNew ?? [])]; let started = 0;
  const closed: string[] = []; const released: string[] = []; const preps: string[] = []; const typed: string[] = []; const supplied: string[] = [];
  const deps: SpawnDeps = {
    elsTarget: () => true,
    run(argv, stdin) {
      calls.push([...argv]);
      if (argv[0] === 'ssh' && argv.includes('bash') && stdin?.includes('HANDSPAWN-PROBE')) return { status: 0, stdout: `${probeLine(w.probe)}\n`, stderr: '' };
      if (argv[0] === 'ssh' && argv.includes('bash') && stdin?.includes('HANDSPAWN-PREP-OK')) { preps.push(stdin); return { status: 0, stdout: 'HANDSPAWN-PREP-OK\n', stderr: '' }; }
      if (argv[0] === 'ssh' && argv.includes('cat')) return w.gate === undefined ? { status: 0, stdout: 'ok 1796194305\n', stderr: '' } : w.gate === '' ? { status: 1, stdout: '', stderr: 'No such file' } : { status: 0, stdout: `${w.gate}\n`, stderr: '' };
      if (argv[1] === 'new') { started = clock; return elsQueue.shift() ?? { status: 0, stdout: '{"address":"mbp:w1/t2/p3","pane":"p3"}\n', stderr: '' }; }
      if (argv[1] === 'pane' && argv[2] === 'close') { closed.push(argv[3]!); return { status: 0, stdout: '', stderr: '' }; }
      if (argv[0] === '/x/eln' && argv[1] === 'secret') { supplied.push(argv.slice(3, 7).join(' ')); return w.supplyFails ? { status: 2, stdout: '', stderr: 'synthetic-sensitive-supply-diagnostic' } : { status: 0, stdout: '{"leaseId":"L1"}', stderr: '' }; }
      if (argv[1] === 'do') { typed.push(`${argv[2]} ${argv[3]!.slice(0, 20)}`); return { status: 0, stdout: '', stderr: '' }; }
      return { status: 127, stdout: '', stderr: `unexpected ${argv.join(' ')}` };
    },
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    now: () => clock,
    log: (l) => { logs.push(l); },
    elsBin: '/x/els',
    elnBin: '/x/eln',
    hqSsh: () => 'hq-host',
    gateDomain: () => undefined,
    hqSeatsRoot: () => '/Users/u/elanous-hq/seats',
    registry: {
      rows: () => reg,
      bind: (seat, host, target, runtime, optIn) => { reg = [...reg.filter((r) => r.address !== seat), { address: seat, host, target, ...(runtime ? { runtime } : {}), optIn }]; },
      remove: (seat) => { reg = reg.filter((r) => r.address !== seat); },
    },
    federation: {
      read: () => fed,
      write: (t) => { fed = t; },
      lint: async () => (w.lintAfter ? w.lintAfter(fed) : []),
    },
    panes: async () => (w.panes === undefined ? [] : w.panes),
    readScreen: async () => (w.screen === undefined ? '› ready' : w.screen),
    screenClass: () => w.screenClassOf ?? null,
    workEvents: (): WorkRow[] => (started && clock >= started + (w.claimAfterMs ?? 20_000) ? [{ ts: new Date(started + 1).toISOString(), seat: 'X', cell: 'NOPE', event: 'claimed' }, { ts: new Date(started + 5).toISOString(), seat: lastSeat, cell: 'CELL-A', event: 'claimed' }] : []),
    paceById: () => ({ 'openai-codex:team': { pace: 1.3, state: 'hot' }, 'openai-codex:third': { pace: 0.4, state: 'even' }, 'openai-codex': { pace: null, state: 'unknown' } }),
    codexAccountOrder: () => ['team', 'third', 'default'],
    releaseCell: async (seat, cell) => { released.push(`${seat}:${cell}`); return 'released'; },
  };
  return { deps, calls, sleeps, logs, closed, released, preps, typed, supplied, setFed: (t: string) => { fed = t; }, reg: () => reg, fed: () => fed, setSeat: (s: string) => { lastSeat = s; } };
}

test('hand rechecks a canary hold acquired during remote preparation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-canary-prep-'));
  const w = world({ probe: { cliVersion: '1.2.3', codex: codexOk } });
  let release: (() => void) | undefined;
  try {
    const run: SpawnDeps['run'] = (argv, stdin, timeout) => {
      const result = w.deps.run(argv, stdin, timeout);
      if (stdin?.includes('HANDSPAWN-PREP-OK')) release = holdCanaryProbe(root, 'mbp', Date.now() + 60_000);
      return result;
    };
    const result = await spawnHand({ host: 'mbp', model: 'luna', runtime: 'codex', claimWaitMin: 0 }, policy, hands,
      { ...w.deps, healthRoot: root, run }, () => '', () => 'true');
    expect(w.preps.length).toBe(1);
    expect(result.outcome).toBe('refused');
    expect(result.line).toContain('canary probe hold');
    expect(w.calls.some(call => call[1] === 'new')).toBe(false);
  } finally { release?.(); rmSync(root, { recursive: true, force: true }); }
});

describe('HAND-SPAWN-CLI pure parts', () => {
  test('next free name skips registry rows, aliases and federation seats', () => {
    expect(nextHandName('HAND-L', 1, new Set(['HAND-L1', 'HAND-L2']))).toBe('HAND-L3');
    expect(nextHandName('HAND-', 2, new Set(['HAND-01']))).toBe('HAND-02');
  });
  test('live hands policy resolves catalog routes for spawn models', () => {
    const loaded = loadHandsModels();
    expect(resolveModel('terra', live, loaded)).toMatchObject({ provider: 'openai-codex', modelId: 'gpt-6.1-terra' });
    expect(resolveModel('luna', live, loaded)).toMatchObject({ provider: 'openai-codex', modelId: 'gpt-6-luna' });
  });
  test('live policy: terra · luna run on eln only — --runtime codex is refused, no codex CLI hand by default', () => {
    expect(live.models.terra!.runtime).toBe('eln');
    expect(live.models.luna!.runtime).toBe('eln');
    expect(() => resolveModel('terra', live, hands, 'codex')).toThrow('not --runtime codex');
    expect(() => resolveModel('luna', live, hands, 'codex')).toThrow('not --runtime codex');
    expect(resolveModel('luna', live, hands).runtime).toBe('eln');
  });

  test('codex auto account = lowest live pace first, at_cap never, unknown last', () => {
    expect(codexAccountCandidates('auto', ['team', 'third', 'default'], { 'openai-codex:team': { pace: 1.3, state: 'hot' }, 'openai-codex:third': { pace: 0.4, state: 'even' } })).toEqual(['third', 'team', 'default']);
    expect(codexAccountCandidates('auto', ['team', 'third'], { 'openai-codex:team': { pace: 2, state: 'at_cap' } })).toEqual(['third']);
    expect(codexAccountCandidates('team', ['team', 'third'], {})).toEqual(['team']);
  });
  test('host cap: count against cores, memory against the share', () => {
    const p = parseHandSpawnPolicy({
      version: 1,
      models: { luna: { runtime: 'codex', hands: 'luna', name: { prefix: 'HAND-L', pad: 1 } } },
      memory_mb: { codex: 200, claude: 500, eln: 350, agy: 300 },
      // 출처: 내부 문서 `WORKER-UNIFY` — a sim host-cap row (HAND-SPAWN-CLI), not the live numbers
      host_cap: { gate_reserve: live.hostCap.gateReserve, facts_max_age_min: live.hostCap.maxAgeMs / 60_000, breach_min: live.hostCap.breachMs / 60_000, per_core: 1.0, memory_share: 0.5, max: 24, match: ['HAND-*'], hosts: { small: { max: 2 } } },
      space: 'HND',
      runtimes: {
        codex: { strip_env: ['OPENAI_API_KEY'], pin: { version: '0.173.0', bin: 'p/{version}/codex' }, homes: { mirror: 'm', default: 'd', named: 'n/{account}' }, args: [], seat_home: { dir: '.ch', links: ['auth.json'] } },
        claude: { strip_env: ['ANTHROPIC_API_KEY'], auth_methods: ['claude.ai'], api_providers: ['firstParty'], subscriptions: ['max'], homes: { default: '.claude', named: '.claude-{account}' } },
        agy: { bin_from: 'body-login', model: 'm', args: [], gui_session: true, trust_file: 't.json' },
        eln: { strip_env: [] },
      },
      first_turn: { gate_wait_sec: 10, gate_poll_sec: 5, screen_after_sec: 0, refuse_screen: ['credits-mode'], claim_wait_min: 0, claim_poll_sec: 5 },
      // 출처: 내부 문서 `WORKER-UNIFY` — a sim retry row (HAND-SPAWN-CLI)
      retry: { els_new: { attempts: 3, backoff_sec: [10, 30] }, transient: ['reset'] },
      prompt: 'p',
      brief: 'b',
    });
    const eight = Array.from({ length: 8 }, (_, i) => ({ seat: `HAND-${i}`, runtime: 'eln' as const }));
    expect(hostCap('big', { cores: 8, memMb: 64000 }, eight, 'codex', p).ok).toBe(false);          // 8 + 1 > 8 cores
    expect(hostCap('big', { cores: 16, memMb: 64000 }, eight, 'codex', p).ok).toBe(true);          // 2800 + 200 ≤ 32000
    expect(hostCap('big', { cores: 64, memMb: 6000 }, eight, 'eln', p).ok).toBe(false);            // 2800 + 350 > 3000
    expect(hostCap('small', { cores: 64, memMb: 640000 }, eight.slice(0, 2), 'codex', p).ok).toBe(false); // host max 2
  });
  test('federation.yaml: the hand\'s lines are inserted as text — every other byte (aligned comments) stays · stop takes exactly them out', () => {
    const plus = federationWithHand(FED, 'HAND-L2', { runtime: 'codex', host: 'mbp', model: 'gpt-6-luna' }, 'HND');
    expect(plus).toBe(`# federation.yaml (sim)
version: 1
root: ~/elanous-hq
hosts:
  mbp:
    ssh: mbp
  minim5:            # second host
    ssh: minim5
seats:
  HAND-L1:
    runtime: codex
    model: gpt-6-luna
    host: minim5
  HAND-L2:
    runtime: codex
    model: gpt-6-luna
    host: mbp
    remote:
      allowed: true
      hosts:
        - mbp
spaces:
  HND:
    seats:
      - HAND-L1   # first luna
      - HAND-L2
`);
    expect(federationWithoutHand(plus, 'HAND-L2', 'HND')).toBe(FED);
    expect(federationWithHand(plus, 'HAND-L2', { runtime: 'codex', host: 'mbp', model: 'gpt-6-luna' }, 'HND')).toBe(plus);
  });
  test('federation.yaml: seat ⊕ HND list added with comments kept, and removed again', () => {
    const plus = federationWithHand(FED, 'HAND-L2', { runtime: 'codex', host: 'mbp', model: 'gpt-6-luna' }, 'HND');
    expect(plus).toContain('# first luna');
    expect(plus).toContain('# federation.yaml (sim)');
    const d = parse(plus) as { seats: Record<string, unknown>; spaces: { HND: { seats: string[] } } };
    expect(d.seats['HAND-L2']).toEqual({ runtime: 'codex', model: 'gpt-6-luna', host: 'mbp', remote: { allowed: true, hosts: ['mbp'] } });
    expect(d.spaces.HND.seats).toEqual(['HAND-L1', 'HAND-L2']);
    const back = parse(federationWithoutHand(plus, 'HAND-L2', 'HND')) as { seats: Record<string, unknown>; spaces: { HND: { seats: string[] } } };
    expect(Object.keys(back.seats)).toEqual(['HAND-L1']);
    expect(back.spaces.HND.seats).toEqual(['HAND-L1']);
  });
  test('launch line: codex strips the API keys, runs the pinned build on the account home and writes the gate first', () => {
    const plan = resolveModel('luna', policy, hands, 'codex');
    const s = launchScript({ seat: 'HAND-L2', host: 'mbp', dir: '/Users/u/elanous-hq/seats/HAND-L2', home: '/Users/u', platform: 'darwin', plan, account: 'third' }, policy);
    expect(s.startsWith('#!/bin/zsh -l\n')).toBe(true);
    expect(s).toContain("printf 'ok %s\\n'");
    expect(s).toContain('exec "${clean_env[@]}" CODEX_HOME=/Users/u/elanous-hq/seats/HAND-L2/.codex-home /Users/u/.local/share/codex-pin/0.173.0/bin/codex -m gpt-6-luna -s danger-full-access -a never \'');
    expect(s.indexOf('spawn-gate')).toBeLessThan(s.indexOf('exec "${clean_env[@]}"'));
  });
  test('launch line: claude checks the keychain subscription inside the tab before exec', () => {
    const plan = resolveModel('claude', policy, hands);
    const s = launchScript({ seat: 'HAND-CC-4', host: 'mbp', dir: '/Users/u/elanous-hq/seats/HAND-CC-4', home: '/Users/u', platform: 'darwin', plan, account: 'default', claude: hands.claude! }, policy);
    expect(s).toContain('auth status --json');
    expect(s).toContain('"subscriptionType" *: *"(max|pro|team|enterprise)"');
    expect(s).toContain('exit 78');
    expect(s).toContain('exec "${clean_env[@]}" claude --dangerously-skip-permissions --model opus \'');
  });
  test('HEAVY-OFFLOAD: a hand on the HQ gets the offload shim dir after .hq-bin and ELANOUS_HOST_ROLE=hq · other hosts none', () => {
    const plan = resolveModel('luna', policy, hands, 'codex');
    const base = { seat: 'HAND-L3', dir: '/Users/u/elanous-hq/seats/HAND-L3', home: '/Users/u', platform: 'darwin' as const, plan, account: 'third' };
    const hq = launchScript({ ...base, host: 'mshq', offloadShimDir: '/Users/u/elanous-hq/bin/offload-shim' }, policy);
    expect(hq).toContain('PATH=/Users/u/elanous-hq/seats/HAND-L3/.hq-bin:/Users/u/elanous-hq/bin/offload-shim:/Users/u/.local/share/elanous/bin:');
    expect(hq).toContain(' ELANOUS_HOST_ROLE=hq ');
    const away = launchScript({ ...base, host: 'mbp' }, policy);
    expect(away).not.toContain('offload-shim');
    expect(away).not.toContain('ELANOUS_HOST_ROLE');
    expect(() => launchScript({ ...base, host: 'mshq', offloadShimDir: '/a b' }, policy)).toThrow('unsafe offload shim path');
  });
});

describe('HAND-SPAWN-CLI sim — spawn', () => {
  test('a hold starting during hand preparation refuses before els new', async () => {
    const root = mkdtempSync(`${tmpdir()}/hand-canary-prep-`);
    const w = world({ probe: { codex: codexOk } });
    const run = w.deps.run;
    let release: (() => void) | undefined;
    const deps = { ...w.deps, canaryRoot: root, run(argv: readonly string[], input?: string, timeout?: number) {
      const result = run(argv, input, timeout);
      if (input?.includes('HANDSPAWN-PREP-OK')) release = holdCanaryProbe(root, 'mbp', Date.now() + 60_000);
      return result;
    } };
    try {
      const result = await spawnHand({ host: 'mbp', model: 'luna', runtime: 'codex' }, policy, hands, deps, () => '', () => 'true');
      expect(result.outcome).toBe('refused');
      expect(result.line).toContain('canary probe hold');
      expect(w.calls.some(c => c[1] === 'new')).toBe(false);
    } finally { release?.(); rmSync(root, { recursive: true, force: true }); }
  });
  test('luna on mbp: auto account by pace → HAND-L2 opened, registered, declared, first claim seen', async () => {
    const w = world({ probe: { codex: codexOk } });
    w.setSeat('HAND-L2');
    const r = await spawnHand({ host: 'mbp', model: 'luna', runtime: 'codex', claimWaitMin: 1 }, policy, hands, w.deps, (seat) => `#!/usr/bin/env bash\nSEAT=${seat}\n`, () => 'true');
    expect(r.outcome).toBe('spawned');
    expect(r.seat).toBe('HAND-L2');
    expect(r.account).toBe('third');
    expect(r.address).toBe('mbp:w1/t2/p3');
    expect(r.claim?.cell).toBe('CELL-A');
    expect(w.reg().find((x) => x.address === 'HAND-L2')).toEqual({ address: 'HAND-L2', host: 'mbp', target: 'els:w1/t2/p3', runtime: 'codex', optIn: false });
    const d = parse(w.fed()) as { seats: Record<string, { model: string; host: string }>; spaces: { HND: { seats: string[] } } };
    expect(d.seats['HAND-L2']!.model).toBe('gpt-6-luna');
    expect(d.spaces.HND.seats).toContain('HAND-L2');
    const elsNew = w.calls.find((c) => c[1] === 'new')!;
    expect(elsNew).toEqual(['/x/els', 'new', '--host', 'mbp', '--ws', 'HND', '--cwd', '/Users/u/elanous-hq/seats/HAND-L2', '--title', 'HAND-L2', '--', '/bin/zsh', '-l', '/Users/u/elanous-hq/seats/HAND-L2/.hq-bin/launch.sh']);
    expect(w.closed).toEqual([]);
    // its own CODEX_HOME (one codex app-server daemon per home) with the account login linked in
    expect(w.preps[0]).toContain("CH='/Users/u/elanous-hq/seats/HAND-L2/.codex-home'; AH='/Users/u/.elanous/remote-parent-credentials/cli-mirror/codex-accounts/third'");
    expect(w.preps[0]).toContain("for f in 'auth.json' 'config.toml' 'packages'; do");
  });

  test('key env that strip cannot remove (Claude settings.json env) → refused, nothing opened', async () => {
    const w = world({ probe: { claude: { ...claudeOk, settingsKeyEnv: ['ANTHROPIC_API_KEY'] } } });
    const r = await spawnHand({ host: 'mbp', model: 'claude' }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('refused');
    expect(r.refusals.join('\n')).toContain('ANTHROPIC_API_KEY (claude settings.json env)');
    expect(w.calls.some((c) => c[1] === 'new')).toBe(false);
    expect(w.calls.some((c) => c[0] === 'ssh' && c.includes('cat'))).toBe(false);
  });

  test('key env in the login shell is stripped at launch (note, not a refusal) · a codex auth.json API key is a refusal', async () => {
    const ok = world({ probe: { shellKeyEnv: ['OPENAI_API_KEY'], codex: codexOk } });
    const dry = await spawnHand({ host: 'mbp', model: 'terra', runtime: 'codex', account: 'team', dryRun: true }, policy, hands, ok.deps, () => '', () => 'true');
    expect(dry.outcome).toBe('dry-run');
    expect(dry.notes.join('\n')).toContain('OPENAI_API_KEY — removed at launch');
    const bad = world({ probe: { codex: { ...codexOk, accounts: { team: { home: true, tokens: true, apiKey: true } } } } });
    const r = await spawnHand({ host: 'mbp', model: 'terra', runtime: 'codex', account: 'team' }, policy, hands, bad.deps, () => '', () => 'true');
    expect(r.outcome).toBe('refused');
    expect(r.refusals.join('\n')).toContain('team: auth.json carries an API key');
    expect(bad.calls.some((c) => c[1] === 'new')).toBe(false);
  });

  test('a host at its cap is refused (18 cores × 1.0 = 18 hands already there)', async () => {
    const full: PaneRow[] = Array.from({ length: 18 }, (_, i) => ({ address: `minim5:w/t${i}/p${i}`, host: 'minim5', seat: `HAND-${100 + i}`, kind: 'eln', working: false }));
    const w = world({ probe: { codex: codexOk }, panes: full });
    const r = await spawnHand({ host: 'minim5', model: 'luna' }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('refused');
    expect(r.refusals[0]).toContain('host cap: minim5: hands 18+1 / cap 18');
    expect(w.calls.some((c) => c[1] === 'new')).toBe(false);
  });

  test('a dropped remote els is retried (10 s, 30 s) and the third try opens the tab · a non-transient error stops at once', async () => {
    const reset = { status: 1, stdout: '', stderr: 'els: remote mbp: Connection reset by peer' };
    const w = world({ probe: { codex: codexOk }, elsNew: [reset, reset] });
    w.setSeat('HAND-L2');
    const r = await spawnHand({ host: 'mbp', model: 'luna', claimWaitMin: 0 }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('spawned');
    expect(w.calls.filter((c) => c[1] === 'new').length).toBe(3);
    expect(w.sleeps.slice(0, 2)).toEqual([10_000, 30_000]);
    const w2 = world({ probe: { codex: codexOk }, elsNew: [{ status: 2, stdout: '', stderr: 'els: no workspace HND' }] });
    const r2 = await spawnHand({ host: 'mbp', model: 'luna' }, policy, hands, w2.deps, () => '', () => 'true');
    expect(r2.outcome).toBe('failed');
    expect(w2.calls.filter((c) => c[1] === 'new').length).toBe(1);
    expect(w2.reg().some((x) => x.address === 'HAND-L2')).toBe(false);
  });

  test('Claude in-tab gate says the keychain login is not a subscription → pane closed, nothing registered', async () => {
    const w = world({ probe: { claude: claudeOk }, gate: 'refused claude login on this host is not a subscription (subscriptionType null)' });
    const r = await spawnHand({ host: 'mbp', model: 'claude' }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('refused');
    expect(r.seat).toBe('HAND-CC-1');
    expect(r.line).toContain('not a subscription');
    expect(w.closed).toEqual(['mbp:w1/t2/p3']);
    expect(w.reg().some((x) => x.address === 'HAND-CC-1')).toBe(false);
    expect(w.fed()).not.toContain('HAND-CC-1');
  });

  test('a «usage credits» first screen → pane closed, refused', async () => {
    const w = world({ probe: { claude: { ...claudeOk, subscriptionType: 'max' } }, screen: 'Now using usage credits', screenClassOf: 'credits-mode' });
    const r = await spawnHand({ host: 'mbp', model: 'claude' }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('refused');
    expect(r.refusals[0]).toContain('credits-mode');
    expect(w.closed.length).toBe(1);
  });

  test('a new federation lint error undoes the declaration, the registry row and the pane', async () => {
    const w = world({ probe: { codex: codexOk }, lintAfter: (t) => (t.includes('HAND-L2') ? [{ level: 'error', message: 'seats.HAND-L2: drift' }] : []) });
    const r = await spawnHand({ host: 'mbp', model: 'luna' }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('failed');
    expect(r.refusals).toEqual(['federation lint: seats.HAND-L2: drift']);
    expect(w.fed()).toBe(FED);
    expect(w.reg().some((x) => x.address === 'HAND-L2')).toBe(false);
    expect(w.closed).toEqual(['mbp:w1/t2/p3']);
  });

  test('a taken --name and an unregistered els target are refused before anything opens', async () => {
    const w = world({ probe: { codex: codexOk } });
    w.deps.elsTarget = () => false;
    const r = await spawnHand({ host: 'elsewhere', model: 'luna', name: 'HAND-L9' }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('refused');
    expect(r.refusals.join('\n')).toContain('HAND-L9 is already a seat or an alias');
    expect(r.refusals.join('\n')).toContain('host elsewhere is not registered as an els remote target');
  });
});

describe('HAND-SPAWN-CLI sim — stop', () => {
  test('mid-turn is refused; --now gives the cell back, closes the pane, drops the row and the declaration', async () => {
    const w = world({ probe: { codex: codexOk } });
    w.setSeat('HAND-L2');
    const r = await spawnHand({ host: 'mbp', model: 'luna', claimWaitMin: 1 }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('spawned');
    w.deps.panes = async () => [{ address: 'mbp:w1/t2/p3', host: 'mbp', seat: 'HAND-L2', kind: 'codex', working: true }];
    const busy = await stopHand({ seat: 'HAND-L2' }, policy, w.deps);
    expect(busy.outcome).toBe('refused');
    expect(busy.line).toContain('mid-turn');
    const s = await stopHand({ seat: 'hand-l2', now: true }, policy, w.deps);
    expect(s.outcome).toBe('stopped');
    expect(w.released).toEqual(['HAND-L2:CELL-A']);
    expect(w.closed).toEqual(['mbp:w1/t2/p3']);
    expect(w.reg().some((x) => x.address === 'HAND-L2')).toBe(false);
    const d = parse(w.fed()) as { seats: Record<string, unknown>; spaces: { HND: { seats: string[] } } };
    expect(Object.keys(d.seats)).toEqual(['HAND-L1']);
    expect(d.spaces.HND.seats).toEqual(['HAND-L1']);
  });

  test('when releaseCell fails, stopHand returns failed and keeps the pane, registry row, and federation declaration for retry', async () => {
    const w = world({ probe: { codex: codexOk } });
    w.setSeat('HAND-L2');
    const r = await spawnHand({ host: 'mbp', model: 'luna', claimWaitMin: 1 }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('spawned');
    w.deps.panes = async () => [{ address: 'mbp:w1/t2/p3', host: 'mbp', seat: 'HAND-L2', kind: 'codex', working: false }];
    let releaseResult = 'release exit 2';
    w.deps.releaseCell = async (seat, cell) => { w.released.push(`${seat}:${cell}`); return releaseResult; };

    const failStop = await stopHand({ seat: 'HAND-L2' }, policy, w.deps);
    expect(failStop.outcome).toBe('failed');
    expect(failStop.released).toBe('release exit 2');
    expect(w.closed).toEqual([]);
    expect(w.reg().some((x) => x.address === 'HAND-L2')).toBe(true);
    const dFail = parse(w.fed()) as { seats: Record<string, unknown>; spaces: { HND: { seats: string[] } } };
    expect('HAND-L2' in dFail.seats).toBe(true);
    expect(dFail.spaces.HND.seats).toContain('HAND-L2');

    releaseResult = 'already-released (unchanged)';
    const retryStop = await stopHand({ seat: 'HAND-L2' }, policy, w.deps);
    expect(retryStop.outcome).toBe('stopped');
    expect(w.released).toEqual(['HAND-L2:CELL-A', 'HAND-L2:CELL-A']);
    expect(w.closed).toEqual(['mbp:w1/t2/p3']);
    expect(w.reg().some((x) => x.address === 'HAND-L2')).toBe(false);
    const dRetry = parse(w.fed()) as { seats: Record<string, unknown>; spaces: { HND: { seats: string[] } } };
    expect(Object.keys(dRetry.seats)).toEqual(['HAND-L1']);
    expect(dRetry.spaces.HND.seats).toEqual(['HAND-L1']);
  });

  test('summarizeReleaseForHandStop distinguishes already-released (ledger unchanged) from true partial release and errors', () => {
    const basePolicy: HandReleasePolicy = {
      on: ['released'],
      seats: ['HAND-*'],
      seatsDir: 'seats',
      worktreeDepth: 1,
      archivePrefix: 'archive',
      reset: {},
      secretGlobs: [],
    };
    const makeDeps = (overrides: Partial<HandReleaseDeps> = {}): HandReleaseDeps => ({
      now: () => new Date('2026-12-02T00:00:00Z'),
      claim: () => ({ cell: 'C1', status: 'yellow', owner: 'DSP', writer: null }),
      clearWriter: () => 'lost',
      returnOwner: () => 'lost',
      heldCells: () => [],
      coordinatorOf: () => 'DSP',
      seatDir: () => '/tmp/fake-seat',
      worktrees: () => [],
      archive: () => 'deadbeef',
      removeWorktree: () => {},
      processesUnder: () => [],
      stop: () => true,
      unreadMail: () => [],
      forwardMail: () => 1,
      runtimeOf: () => 'eln',
      requestReset: () => false,
      listDir: () => [],
      record: () => {},
      ...overrides,
    });

    const cleanNotHeld = releaseHand({ seat: 'HAND-1', cell: 'C1', event: 'released' }, basePolicy, makeDeps());
    expect(cleanNotHeld.status).toBe('done');
    expect(cleanNotHeld.errors).toEqual([]);
    expect(summarizeReleaseForHandStop(0, cleanNotHeld)).toBe('released');
    expect(summarizeReleaseForHandStop(1, { claim: { writer: 'not-held', owner: 'not-held' }, errors: [] })).toBe('already-released (unchanged)');

    const claimError = releaseHand(
      { seat: 'HAND-1', cell: 'C1', event: 'released' },
      basePolicy,
      makeDeps({ claim: () => { throw new Error('ledger offline'); } }),
    );
    expect(claimError.status).toBe('partial');
    expect(claimError.errors.some((e) => e.startsWith('claim:'))).toBe(true);
    expect(summarizeReleaseForHandStop(1, claimError)).toContain('released (partial');

    const withKeptIgnored = releaseHand(
      { seat: 'HAND-1', cell: 'C1', event: 'released' },
      basePolicy,
      makeDeps({ worktrees: () => [{ path: '/tmp/fake-seat/wt-1', branch: 'feat', head: 'abc', dirty: false, unpushed: 0, ignored: true }] }),
    );
    expect(withKeptIgnored.status).toBe('partial');
    expect(summarizeReleaseForHandStop(1, withKeptIgnored)).toContain('released (partial');

    expect(summarizeReleaseForHandStop(0)).toBe('released');
    expect(summarizeReleaseForHandStop(1, { claim: { writer: 'swapped', owner: 'not-held' }, errors: [] })).toContain('released (partial');
    expect(summarizeReleaseForHandStop(2)).toBe('release exit 2');
  });
});

describe('HAND-SPAWN-CLI — terra · luna on eln by default (CEO 12-02 17:1x)', () => {
  test('terra without --runtime = an eln tab on the codex subscription · registry eln (mail wake) · declared with its provider', async () => {
    const w = world({ probe: {} });
    w.setSeat('HAND-T1');
    const r = await spawnHand({ host: 'mbp', model: 'terra', claimWaitMin: 1 }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('spawned');
    expect(r.runtime).toBe('eln');
    expect(r.launch).toContain('exec "${clean_env[@]}" eln --provider openai-codex --model gpt-6.1-terra\n');
    expect(r.launch).not.toContain('CODEX_HOME');
    expect(w.reg().find((x) => x.address === 'HAND-T1')).toEqual({ address: 'HAND-T1', host: 'mbp', target: 'els:w1/t2/p3', runtime: 'eln', optIn: true });
    const d = parse(w.fed()) as { seats: Record<string, unknown> };
    expect(d.seats['HAND-T1']).toEqual({ runtime: 'eln', provider: 'openai-codex', model: 'gpt-6.1-terra', host: 'mbp', remote: { allowed: true, hosts: ['mbp'] } });
  });
  test('--account pins the codex account for eln (ELANOUS_CODEX_ACCOUNT ⊕ its mirrored home) · a home with no login is refused', async () => {
    const w = world({ probe: { codex: codexOk } });
    const r = await spawnHand({ host: 'mbp', model: 'terra', account: 'team', dryRun: true }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('dry-run');
    expect(r.launch).toContain('exec "${clean_env[@]}" ELANOUS_CODEX_ACCOUNT=team ELANOUS_CODEX_ACCOUNT_HOME=/Users/u/.elanous/remote-parent-credentials/cli-mirror/codex-accounts/team eln --provider openai-codex --model gpt-6.1-terra');
    const bad = world({ probe: { codex: { bin: false, version: null, accounts: { team: { home: true, tokens: false, apiKey: false } } } } });
    const r2 = await spawnHand({ host: 'mbp', model: 'terra', account: 'team' }, policy, hands, bad.deps, () => '', () => 'true');
    expect(r2.outcome).toBe('refused');
    expect(r2.refusals.join('\n')).toContain('codex account team on mbp: no ChatGPT login');
    expect(bad.calls.some((c) => c[1] === 'new')).toBe(false);
  });
  test('a body the model does not run on is refused before anything is probed', async () => {
    const w = world({ probe: {} });
    const r = await spawnHand({ host: 'mbp', model: 'terra', runtime: 'claude' }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('refused');
    expect(r.refusals[0]).toBe('--model terra runs on eln · codex, not --runtime claude');
    expect(w.calls.length).toBe(0);
  });
});

describe('HAND-SPAWN-CLI follow-ups (12-02 live)', () => {
  test('an eln hand gets the first line typed into its tab · a codex hand does not', async () => {
    const w = world({ probe: {} });
    const r = await spawnHand({ host: 'mbp', model: 'terra', claimWaitMin: 0 }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('spawned');
    expect(w.typed).toEqual(['mbp:w1/t2/p3 너는 손 자리 HAND-T1 이다(t']);
    const c = world({ probe: { codex: codexOk } });
    await spawnHand({ host: 'mbp', model: 'luna', runtime: 'codex', claimWaitMin: 0 }, policy, hands, c.deps, () => '', () => 'true');
    expect(c.typed).toEqual([]);
  });
  test('federation.yaml is re-read right before the write — a seat another spawn added meanwhile survives', async () => {
    const w = world({ probe: {} });
    const orig = w.deps.registry.bind;
    w.deps.registry.bind = (...a) => { w.setFed(w.deps.federation.read()!.replace('seats:\n', 'seats:\n  HAND-OTHER:\n    runtime: eln\n')); orig(...a); };
    const r = await spawnHand({ host: 'mbp', model: 'terra', claimWaitMin: 0 }, policy, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('spawned');
    const d = parse(w.fed()) as { seats: Record<string, unknown> };
    expect(Object.keys(d.seats).sort()).toEqual(['HAND-L1', 'HAND-OTHER', 'HAND-T1']);
  });
});

describe('HAND-ENV-VIA-ELN-SECRET first slice', () => {
  const withItems = { ...policy, secrets: { ttl: '6h', items: { ...policy.secrets.items, eln: ['zai-api-key'] } } };
  test('the installed runtime starts with seat metadata and no inherited credentials or executable search path', () => {
    const home = mkdtempSync(`${tmpdir()}/hand-env-`);
    try {
      const dir = `${home}/seat`;
      mkdirSync(`${dir}/.hq-bin`, { recursive: true });
      writeFileSync(`${dir}/.hq-bin/eln`, '#!/bin/sh\n/usr/bin/printenv\n', { mode: 0o700 });
      const script = launchScript({
        home, dir, host: 'fixture-host', seat: 'HAND-FIXTURE', platform: 'linux',
        plan: resolveModel('glm', policy, hands),
      }, policy);
      const child = Bun.spawnSync(['/bin/bash', '-s'], {
        stdin: Buffer.from(script),
        env: { HOME: home, PATH: '/usr/bin:/bin:/inherited-bin', TERM: 'xterm', EXTERNAL_SERVICE_TOKEN: 'synthetic-value' },
      });
      expect(child.exitCode).toBe(0);
      const env = child.stdout.toString().split('\n');
      expect(env).toContain(`HOME=${home}`);
      expect(env).toContain('TERM=xterm');
      expect(env).toContain('ELANOUS_TRACK=HAND-FIXTURE');
      expect(env.some((line) => line.includes('synthetic-value') || line.includes('/inherited-bin'))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  test('a body with vault items gets them leased to its host before the seat folder is written', async () => {
    const w = world({ probe: {} });
    const r = await spawnHand({ host: 'mbp', model: 'glm', claimWaitMin: 0 }, withItems, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('spawned');
    expect(w.supplied).toEqual(['zai-api-key --to host:mbp --ttl']);
    expect(r.steps).toContain('secret zai-api-key → host:mbp (lease 6h)');
  });
  test('a supply the vault refuses is a refusal — nothing written, nothing opened', async () => {
    const w = world({ probe: {}, supplyFails: true });
    const r = await spawnHand({ host: 'mbp', model: 'glm' }, withItems, hands, w.deps, () => '', () => 'true');
    expect(r.outcome).toBe('refused');
    expect(r.refusals[0]).toBe('eln secret supply zai-api-key → host:mbp failed (exit 2)');
    expect(JSON.stringify({ result: r, logs: w.logs })).not.toContain('synthetic-sensitive-supply-diagnostic');
    expect(w.preps).toEqual([]);
    expect(w.calls.some((c) => c[1] === 'new')).toBe(false);
  });
  test('the live policy supplies nothing yet (items move in one by one)', () => {
    expect(Object.values(policy.secrets.items).every((l) => l.length === 0)).toBe(true);
  });
});
