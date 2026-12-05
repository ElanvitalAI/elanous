// HAND-SPAWN-CLI — the done-when scene of board cell HAND-SPAWN-CLI (내부 문서 `SIMKIT` §1 · §4).
//
// done-when: on an allowed host `eln hand spawn --host <h> --model <model> --account <a>` opens ONE hand with zero human
// terminal interaction, and after federation registration · environment sanitization · health verification the hand has
// claimed a real board cell — execution and ledger receipts.
//
// The path driven here is the product's own: src/kit/hand-spawn/live.ts `spawnHand` — the function `eln hand spawn`
// (src/kit/hand-spawn/cli.ts) calls — over the real numbers: graphs/policies/hand-spawn.yaml · graphs/policies/llm/hands.yaml ·
// the real first-screen classifier src/kit/tab-health over graphs/policies/hand-tab-screen.yaml · the real HQ wrapper
// src/kit/remote-hand ⊕ the real hand-folder command src/kit/hand-workspace. Fake is only the outside world, all of it under
// ctx.universeRoot: one ssh host that materialises the seat folder on disk, one els that opens the pane and runs the launch
// line's gate step, one seat registry, one federation.yaml and one work-facts ledger — so every receipt checked below is a
// file on disk. Expected values are independent scenario data except the model ID, which comes from the shared catalog;
// the fake host, account name and HQ folder name are synthetic (the folder name comes from src/kit/resource-facts).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadHandSpawnPolicy, loadHandsModels } from '../../../kit/hand-spawn/index.js';
import { spawnHand, type PaneRow, type RunResult, type SpawnDeps, type SpawnOptions, type WorkRow } from '../../../kit/hand-spawn/live.js';
import { remoteEnsureCommand } from '../../../kit/hand-workspace/index.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../../../kit/resource-facts/defaults.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { readScreenSignatures, screenClass } from '../../../kit/tab-health/index.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const POLICY = loadHandSpawnPolicy();
const HANDS = loadHandsModels();
const SCREEN_SIGNATURES = readScreenSignatures();

/** The HQ folder a hand's seat lives under — read from the resource-facts defaults, the same accessor live.ts uses. */
const HQ_DIR = DEFAULT_SEAT_STATE_SEGMENTS[0]!;
const HQ_SSH = 'hqs';
const ELS = '/fake/bin/els';
const ELN = '/fake/bin/eln';
/** The fake clock the whole scene runs on (대표 12-02 16:0x — the cell this scene is evidence for). */
const START_MS = Date.parse('2026-12-02T16:00:00.000Z');
const CLAIM_TS = '2026-12-02T16:07:00.000Z';
const CELL = 'SIM-HAND-CELL-1';
/** A hand screen the real classifier (graphs/policies/hand-tab-screen.yaml) reads as healthy: no class matches. */
const HEALTHY_SCREEN = '› eln 0.4.5 · seat HAND-T1 · host hosta\n  우편 0 · 일감 3\n  worktree 준비 완료\n';
const CREDITS_SCREEN = 'Now using usage credits';

/** The allowed hosts: `hosts:` is what preflight reads to decide a host is allowed. One seat already sits on hostb. */
const FEDERATION = `# federation.yaml (sim scene)
version: 1
root: ~/sim-hq
hosts:
  hosta:
    ssh: hosta
  hostb:            # second host
    ssh: hostb
seats:
  HAND-L1:
    runtime: eln
    model: sim-luna
    host: hostb
spaces:
  HND:
    seats:
      - HAND-L1   # first luna
`;

interface RegRow {
  readonly address: string;
  readonly host?: string;
  readonly target?: string;
  readonly runtime?: string;
  readonly optIn?: boolean;
}

interface HostCase {
  readonly name: string;
  readonly host: string;
  readonly paneKind: string;
  /** Key variable NAMES in the host's login shell environment (the probe reports names, never values). */
  readonly shellKeyEnv: readonly string[];
  readonly screen: string;
  /** Where the fake hand claims its cell: at exec (the prompt is on its command line) · when the first line is typed · never. */
  readonly claimsOn: 'exec' | 'typed' | 'never';
}

/** Read one POSIX single-quoted literal (src/kit/hand-spawn `shq` output: `'…'`, each inner `'` as `'\''`) at `i`. */
function readShq(text: string, i: number): { value: string; end: number } | null {
  if (text[i] !== "'") return null;
  let out = '';
  let at = i + 1;
  for (;;) {
    while (at < text.length && text[at] !== "'") { out += text[at]!; at += 1; }
    if (at >= text.length) return null;
    at += 1;
    if (text[at] === '\\' && text[at + 1] === "'") {
      out += "'"; at += 2;
      if (text[at] !== "'") return null;
      at += 1; continue;
    }
    return { value: out, end: at };
  }
}

/** The argument of the prep script's `printf '%s' <arg> > <marker>` — what the host's bash writes into <marker>. The
 *  argument keeps its own newlines (shq quotes, it does not escape), so this scans the whole script, not line by line. */
function printfArg(script: string, marker: string): string | null {
  const head = "printf '%s' ";
  for (let at = script.indexOf(head); at >= 0; at = script.indexOf(head, at + head.length)) {
    const got = readShq(script, at + head.length);
    if (got && script.slice(got.end).startsWith(` ${marker}`)) return got.value;
  }
  return null;
}

/** One fake host ⊕ one fake HQ side (registry · federation.yaml · work ledger), both under ctx.universeRoot. */
function fakeWorld(ctx: SimWorldScenarioContext, c: HostCase) {
  const root = join(ctx.universeRoot, c.name);
  const home = join(root, 'host-home');          // the remote host's HOME
  const hq = join(root, 'hq');                   // HQ: the registry, federation.yaml and the work ledger live here
  const hqSeats = join(hq, 'seats');
  mkdirSync(hqSeats, { recursive: true });   // the host's own seat folder is created by the prep step, as on a real host
  const registryFile = join(hq, 'seat-registry.json');
  const federationFile = join(hq, 'federation.yaml');
  const ledgerFile = join(hq, 'work-facts.jsonl');
  writeFileSync(registryFile, `${JSON.stringify({ version: 1, seats: [] })}\n`);
  writeFileSync(federationFile, FEDERATION);
  writeFileSync(ledgerFile, '');

  const calls: string[][] = [];
  const typed: string[] = [];
  const closed: string[] = [];
  const panes: PaneRow[] = [];
  let clock = START_MS;

  const probeFacts = JSON.stringify({
    platform: 'darwin', home, cores: 18, memMb: 131072, eln: true, shellKeyEnv: c.shellKeyEnv,
    codex: { bin: true, version: 'codex-cli 0.173.0', accounts: { crew: { home: true, tokens: true, apiKey: false } } },
    claude: { bin: true, loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', settingsKeyEnv: [], apiKeyHelper: false },
  });
  const readRegistry = (): RegRow[] => (JSON.parse(readFileSync(registryFile, 'utf8')) as { seats: RegRow[] }).seats;
  const writeRegistry = (seats: readonly RegRow[]) => writeFileSync(registryFile, `${JSON.stringify({ version: 1, seats })}\n`);
  const readLedger = (): WorkRow[] => readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as WorkRow);
  const claim = (seat: string) => {
    if (c.claimsOn === 'never') return;
    appendFileSync(ledgerFile, `${JSON.stringify({ ts: CLAIM_TS, seat, cell: CELL, event: 'claimed' })}\n`);
  };

  const deps: SpawnDeps = {
    run(argv: readonly string[], stdin?: string): RunResult {
      calls.push([...argv]);
      const bin = argv[0];
      const sub = argv[1];
      if (bin === 'ssh' && sub === '-o') {
        // ssh -o BatchMode=yes -o ConnectTimeout=8 <host> <command…> — BatchMode: no password prompt, no terminal
        if (argv[6] === 'cat') {
          const path = argv[7]!;
          return existsSync(path)
            ? { status: 0, stdout: readFileSync(path, 'utf8'), stderr: '' }
            : { status: 1, stdout: '', stderr: `cat: ${path}: No such file or directory` };
        }
        if (stdin?.includes('HANDSPAWN-PROBE')) return { status: 0, stdout: `HANDSPAWN-PROBE ${probeFacts}\n`, stderr: '' };
        if (stdin?.includes('HANDSPAWN-PREP-OK')) {
          const dir = /^D='(.*)'$/m.exec(stdin)?.[1];
          const launch = printfArg(stdin, '> launch.sh');
          if (!dir || launch === null) return { status: 4, stdout: 'HANDSPAWN-PREP-ERROR launch\n', stderr: '' };
          mkdirSync(join(dir, '.hq-bin'), { recursive: true });
          writeFileSync(join(dir, '.hq-bin', 'launch.sh'), launch);
          return { status: 0, stdout: 'HANDSPAWN-PREP-OK\n', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: `unexpected ssh ${argv.join(' ')}` };
      }
      if (bin === ELS && sub === 'new') {
        const seat = argv[argv.indexOf('--title') + 1]!;
        const launchPath = argv[argv.length - 1]!;
        const launch = existsSync(launchPath) ? readFileSync(launchPath, 'utf8') : '';
        const gate = /^GATE=(.*)$/m.exec(launch)?.[1];
        if (!gate) return { status: 1, stdout: '', stderr: 'els new: the launch line names no gate file' };
        // the pane starts: the launch line writes its gate before it execs the agent
        writeFileSync(gate, `ok ${Math.floor(clock / 1000)}\n`);
        const address = `${c.host}:w1/t2/p3`;
        panes.push({ address, host: c.host, seat, kind: c.paneKind, working: false });
        if (c.claimsOn === 'exec') claim(seat);
        return { status: 0, stdout: `${JSON.stringify({ address, pane: 'p3' })}\n`, stderr: '' };
      }
      if (bin === ELS && sub === 'do') {
        typed.push(argv[3]!);
        const seat = panes[panes.length - 1]?.seat;
        if (seat) claim(seat);
        return { status: 0, stdout: '', stderr: '' };
      }
      if (bin === ELS && sub === 'pane' && argv[2] === 'close') { closed.push(argv[3]!); return { status: 0, stdout: '', stderr: '' }; }
      if (bin === ELN && sub === 'secret') return { status: 0, stdout: '{"leaseId":"SIM-LEASE-1"}\n', stderr: '' };
      return { status: 127, stdout: '', stderr: `unexpected ${argv.join(' ')}` };
    },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    log: (line) => ctx.recorder.event('hand-spawn', { line }),
    elsBin: ELS,
    elnBin: ELN,
    hqSsh: () => HQ_SSH,
    gateDomain: () => undefined,
    hqSeatsRoot: () => hqSeats,
    registry: {
      rows: () => readRegistry(),
      bind: (seat, host, target, runtime, optIn) => writeRegistry([...readRegistry().filter((r) => r.address !== seat), { address: seat, host, target, ...(runtime ? { runtime } : {}), optIn }]),
      remove: (seat) => writeRegistry(readRegistry().filter((r) => r.address !== seat)),
    },
    federation: {
      read: () => readFileSync(federationFile, 'utf8'),
      write: (text) => writeFileSync(federationFile, text),
      lint: async () => [],
    },
    panes: async () => [...panes],
    readScreen: async () => c.screen,
    screenClass: (screen) => screenClass(screen, SCREEN_SIGNATURES),
    workEvents: (sinceMs) => readLedger().filter((r) => Date.parse(r.ts) >= sinceMs),
    paceById: () => ({}),
    codexAccountOrder: () => ['crew', 'other', 'default'],
    releaseCell: async () => 'released',
  };

  return {
    calls,
    typed,
    closed,
    home,
    elsNew: () => calls.filter((a) => a[0] === ELS && a[1] === 'new'),
    tty: () => calls.filter((a) => a.some((x) => x === '-t' || x === '-it' || x === '--tty')),
    launchText: (seat: string) => {
      const path = join(home, HQ_DIR, 'seats', seat, '.hq-bin', 'launch.sh');
      return existsSync(path) ? readFileSync(path, 'utf8') : null;
    },
    readRegistry,
    readLedger,
    federationText: () => readFileSync(federationFile, 'utf8'),
    openHand: (opts: SpawnOptions) => spawnHand(opts, POLICY, HANDS, deps,
      (seat, platform) => remoteHandWrapper(HQ_SSH, seat, hqSeats, { platform }),
      (seat, hqRoot) => remoteEnsureCommand(seat, hqRoot, 'remote')),
  };
}

interface FedDoc {
  readonly seats: Record<string, { runtime?: string; provider?: string; model?: string; host?: string }>;
  readonly spaces: Record<string, { seats?: string[] }>;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-SPAWN-CLI',
  title: 'eln hand spawn opens one hand on a declared host with zero human terminal interaction: sanitized env, federation + registry receipt, health gate, then a real board cell claim',
  async run(ctx) {
    const checks: { name: string; pass: boolean; observed: unknown }[] = [];
    const check = (name: string, pass: boolean, observed: unknown) => {
      checks.push({ name, pass, observed });
      ctx.recorder.event('check', { name, pass, observed });
    };

    // ① the done-when's own run — terra · account crew · hosta (a host federation.yaml declares)
    ctx.recorder.step('spawn-terra-hosta');
    const a = fakeWorld(ctx, { name: 'terra-hosta', host: 'hosta', paneKind: 'eln', shellKeyEnv: [], screen: HEALTHY_SCREEN, claimsOn: 'typed' });
    const ra = await a.openHand({ host: 'hosta', model: 'terra', account: 'crew', claimWaitMin: 1 });
    ctx.recorder.event('spawn-result', { case: 'terra-hosta', result: ra });
    const seatDir = join(a.home, HQ_DIR, 'seats', 'HAND-T1');
    check("one hand opens on the allowed host under the model's own seat prefix",
      ra.outcome === 'spawned' && ra.seat === 'HAND-T1' && ra.account === 'crew' && ra.address === 'hosta:w1/t2/p3' && a.elsNew().length === 1,
      { outcome: ra.outcome, seat: ra.seat, account: ra.account, address: ra.address, elsNew: a.elsNew().length, line: ra.line });
    check("the tab opens in the HND space on the hand's own seat folder",
      JSON.stringify(a.elsNew()[0] ?? []) === JSON.stringify([ELS, 'new', '--host', 'hosta', '--ws', 'HND', '--cwd', seatDir, '--title', 'HAND-T1', '--', '/bin/zsh', '-l', `${seatDir}/.hq-bin/launch.sh`]),
      a.elsNew()[0] ?? []);
    check('zero human terminal interaction: no tty is opened and the spawn types the first line itself',
      a.tty().length === 0 && a.typed.length === 1 && a.typed[0]!.startsWith('너는 손 자리 HAND-T1 이다(terra · hosta · 계정 crew)') && ra.refusals.length === 0,
      { tty: a.tty().length, typed: a.typed, refusals: ra.refusals });
    const rowA = a.readRegistry().find((r) => r.address === 'HAND-T1');
    const fedA = parse(a.federationText()) as FedDoc;
    check('federation registration receipt: the registry row and federation.yaml both declare the hand',
      JSON.stringify(rowA ?? null) === JSON.stringify({ address: 'HAND-T1', host: 'hosta', target: 'els:w1/t2/p3', runtime: 'eln', optIn: true })
      && fedA.seats['HAND-T1']?.runtime === 'eln' && fedA.seats['HAND-T1']?.provider === 'openai-codex'
      && fedA.seats['HAND-T1']?.model === catalogRouteModelId('terra') && fedA.seats['HAND-T1']?.host === 'hosta'
      && (fedA.spaces['HND']?.seats ?? []).includes('HAND-T1'),
      { row: rowA ?? null, seat: fedA.seats['HAND-T1'] ?? null, hnd: fedA.spaces['HND']?.seats ?? [] });
    check('health verified before the cell: the launch line wrote its gate and the real screen classifier found no refusal class',
      ra.steps.includes('gate ok') && ra.steps.includes('screen ok') && a.closed.length === 0,
      { steps: ra.steps, closed: a.closed });
    check('ledger receipt: the hand claimed a real board cell',
      JSON.stringify(ra.claim ?? null) === JSON.stringify({ cell: CELL, ts: CLAIM_TS })
      && a.readLedger().some((r) => r.event === 'claimed' && r.seat === 'HAND-T1' && r.cell === CELL),
      { claim: ra.claim ?? null, ledger: a.readLedger() });

    // ② sanitization — the launch line a claude hand actually gets on the host (read back off the fake host's disk)
    ctx.recorder.step('spawn-claude-sanitized-env');
    const b = fakeWorld(ctx, { name: 'claude-hosta', host: 'hosta', paneKind: 'claude', shellKeyEnv: [], screen: HEALTHY_SCREEN, claimsOn: 'exec' });
    const rb = await b.openHand({ host: 'hosta', model: 'claude', account: 'crew', claimWaitMin: 1 });
    ctx.recorder.event('spawn-result', { case: 'claude-hosta', result: rb });
    const launchB = b.launchText('HAND-CC-1');
    check('environment sanitization: the launch line removes the API keys and the OAuth token before it execs',
      rb.outcome === 'spawned' && rb.seat === 'HAND-CC-1' && launchB !== null
      && launchB.includes('exec env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR=')
      && launchB.includes('/.claude-crew claude --dangerously-skip-permissions --model opus')
      && launchB.includes('auth status --json'),
      { outcome: rb.outcome, seat: rb.seat, launch: launchB });

    // ③ the three refusals that make ① and ② mean something — each of them opens nothing
    ctx.recorder.step('refuse-residual-key-env');
    const d = fakeWorld(ctx, { name: 'terra-keyenv', host: 'hosta', paneKind: 'eln', shellKeyEnv: ['OPENAI_API_KEY'], screen: HEALTHY_SCREEN, claimsOn: 'never' });
    const rd = await d.openHand({ host: 'hosta', model: 'terra', account: 'crew', claimWaitMin: 0 });
    check('a key env the strip list cannot remove refuses the hand and opens nothing',
      rd.outcome === 'refused' && rd.refusals.length === 1 && rd.refusals[0]!.startsWith('key env would reach the hand: OPENAI_API_KEY')
      && d.elsNew().length === 0 && d.readRegistry().length === 0,
      { outcome: rd.outcome, refusals: rd.refusals, elsNew: d.elsNew().length, registry: d.readRegistry() });

    ctx.recorder.step('refuse-undeclared-host');
    const e = fakeWorld(ctx, { name: 'terra-undeclared', host: 'elsewhere', paneKind: 'eln', shellKeyEnv: [], screen: HEALTHY_SCREEN, claimsOn: 'never' });
    const re = await e.openHand({ host: 'elsewhere', model: 'terra', account: 'crew', claimWaitMin: 0 });
    check('a host federation.yaml does not declare is not an allowed host: refused, nothing opened',
      re.outcome === 'refused' && re.refusals.length === 1
      && re.refusals[0]! === 'host elsewhere is not declared in federation.yaml hosts — declare it (ssh name) first'
      && e.elsNew().length === 0,
      { outcome: re.outcome, refusals: re.refusals, elsNew: e.elsNew().length });

    ctx.recorder.step('refuse-credits-mode-screen');
    const f = fakeWorld(ctx, { name: 'claude-credits', host: 'hosta', paneKind: 'claude', shellKeyEnv: [], screen: CREDITS_SCREEN, claimsOn: 'never' });
    const rf = await f.openHand({ host: 'hosta', model: 'claude', account: 'crew', claimWaitMin: 0 });
    check('a credits-mode first screen fails the health check: the pane is closed and the hand stays unregistered',
      rf.outcome === 'refused' && rf.refusals.length === 1
      && rf.refusals[0]! === 'the first screen is credits-mode — the hand would not run on the subscription'
      && f.closed.length === 1 && f.readRegistry().length === 0,
      { outcome: rf.outcome, refusals: rf.refusals, closed: f.closed, registry: f.readRegistry() });

    const passed = checks.filter((c) => c.pass).length;
    ctx.recorder.event('simkit.metric', { tasks: checks.length, completed: passed, hints: 0, calls: a.calls.length + b.calls.length + d.calls.length + e.calls.length + f.calls.length });
    const failed = checks.filter((c) => !c.pass);
    return failed.length > 0
      ? { ok: false, reason: failed.map((c) => c.name).join('; '), diff: failed.map((c) => `${c.name}: ${JSON.stringify(c.observed)}`).join('\n') }
      : { ok: true };
  },
}];
