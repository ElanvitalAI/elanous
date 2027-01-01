// HAND-SPAWN-CLI — the live half of `eln hand spawn` / `eln hand stop` (pure half: ./index.ts · numbers: graphs/policies/hand-spawn.yaml).
// Every outside touch is one dependency (ssh · els · registry · federation.yaml · lint · fed-state) so the sim drives the same
// code path with literals. Order (each step names itself in `steps`; a later failure undoes what this run wrote):
//   probe (one ssh) → preflight → seat folder ⊕ wrapper ⊕ launch line ⊕ seat files (one ssh) → els new (retry) → gate file →
//   screen → registry row → federation.yaml ⊕ lint → first claim.
import { heldHand } from '../../seat/seat-drive-lease.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { canaryProbeHeld } from '../../worker/canary-probe-hold.js';
import { distinctPanes, liveHosts, placeSpawn } from './placement.js';
import { finishAttempt, reserve, type Canary } from './spawn-health.js';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import {
  CODEX_PROVIDER, claudeConfigDir, codexHome, federationDecl, federationWithHand, federationWithoutHand, fill, firstClaim, gateFile,
  isTransient, backoffSec, keyEnvNames, launchScript, matchesHand, newLintErrors, nextHandName, openCellOf, parseProbe,
  preflight, registryRuntime, resolveModel, seatFiles, shq, codexAccountCandidates,
  type HandSpawnPolicy, type HandsModels, type HostHand, type ModelPlan, type PreflightVerdict, type ProbeFacts, type SpawnRuntime,
} from './index.js';
import { agyBinPolicy } from '../../acp/agy-bin-policy.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';

export interface RunResult { readonly status: number | null; readonly stdout: string; readonly stderr: string }
export interface PaneRow { readonly pid?: number; readonly address: string; readonly host: string; readonly seat: string; readonly kind: string; readonly driveHolder?: boolean; readonly working: boolean }
export interface LintRow { readonly level: string; readonly message: string }
export interface WorkRow { readonly ts: string; readonly seat: string; readonly cell: string; readonly event: string }

export interface SpawnDeps {
  handRelay?(host: string): { url: string | null; backend: string | null; why: string };
  readonly healthRoot?: string;
  readonly canaryRoot?: string;
  /** argv → result (ssh · els). stdin optional. */
  run(argv: readonly string[], stdin?: string, timeoutMs?: number): RunResult;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
  /** The installed els (absolute). */
  readonly elsBin: string;
  elsTarget(host: string): boolean;
  /** The installed eln (absolute) — `eln secret supply` runs on HQ. */
  readonly elnBin: string;
  /** Optional external policy and inventory readers for an isolated host probe. */
  readonly offload?: { loadPolicy(): import('../heavy-offload/index.js').OffloadPolicy; hqHosts(): readonly string[] };
  /** The HQ ssh name the wrapper falls back to when the arbiter is unreachable. */
  hqSsh(): string;
  /** HQ-QUERY-GATE domain for the wrapper (undefined = ssh only). */
  gateDomain(): string | undefined;
  /** HOST-MEMORY-LEDGER: what HQ says of this host's memory seats (undefined = none) — default: its knob in the world ledger. */
  bodySeats?(host: string): string | undefined;
  /** HQ seats root (where the wrapper runs federation commands under the seat's name). */
  hqSeatsRoot(): string;
  registry: {
    /** Addresses ⊕ aliases in use · the row of a seat. */
    rows(): ReadonlyArray<{ readonly address: string; readonly aliases?: readonly string[]; readonly host?: string; readonly target?: string; readonly runtime?: string }>;
    bind(seat: string, host: string, target: string, runtime: 'eln' | 'claude-code' | 'codex' | null, optIn: boolean): void;
    remove(seat: string): void;
  };
  federation: {
    /** The declaration's text · null = none. */
    read(): string | null;
    write(text: string): void;
    lint(): Promise<readonly LintRow[]>;
  };
  /** Live hand panes on every els host · null = els does not answer. */
  panes(): Promise<readonly PaneRow[] | null>;
  readScreen(address: string): Promise<string | null>;
  /** HAND-SCREEN-SELF-HEAL: the cheap-tier classifier ⊕ verdict cache for unseen first screens · omitted = structural fallback only. */
  screenJudge?(policy: import('./screen-judge.js').ScreenJudgePolicy): import('./screen-judge.js').ScreenJudgePorts;
  screenClass(screen: string): string | null;
  /** Work events since a time (fed-state work facts folded); 0 requests the whole history. */
  workEvents(sinceMs: number): readonly WorkRow[];
  /** Live pace per account id (llm/mix.yaml) — codex auto account. */
  paceById(): Readonly<Record<string, { pace: number | null; state: string }>>;
  codexAccountOrder(): readonly string[];
  /** stop: give a claimed cell back (the hand-release ritual) — one result line. */
  releaseCell(seat: string, cell: string): Promise<string>;
}

export interface SpawnOptions {
  readonly spot?: boolean;
  readonly host: string;
  readonly model: string;
  readonly account?: string;
  readonly name?: string;
  readonly dryRun?: boolean;
  /** Minutes to wait for the first claim (default policy first_turn.claim_wait_min · 0 = do not wait). */
  readonly claimWaitMin?: number;
  /** The agent body (default = the model's runtime in hand-spawn.yaml) — eln · codex · claude · agy. */
  readonly runtime?: string;
}

export type SpawnOutcome = 'spawned' | 'spawned-no-claim' | 'refused' | 'failed' | 'dry-run';
export interface SpawnResult {
  readonly outcome: SpawnOutcome;
  readonly seat?: string;
  readonly host: string;
  readonly model: string;
  readonly runtime?: SpawnRuntime;
  readonly account?: string;
  readonly address?: string;
  readonly claim?: { readonly cell: string; readonly ts: string } | null;
  readonly refusals: readonly string[];
  readonly notes: readonly string[];
  readonly steps: readonly string[];
  readonly launch?: string;
  /** One line for a person / a mail. */
  readonly line: string;
}

export const SSH = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8'];
const short = (s: string, n = 160) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const hqDirName = (): string => DEFAULT_SEAT_STATE_SEGMENTS[0]!;

/** The agy candidates and launch timeout the host probe walks — the same list as the ACP resolver (agy-bin-policy · #43184). */
export function agyProbeVars(): Record<string, string> {
  const { candidates, timeoutMs } = agyBinPolicy();
  if (candidates.some((c) => /\s/.test(c))) throw new Error('body-login policy: agy bin candidates must not contain spaces');
  return { HS_AGY_BINS: candidates.join(' '), HS_AGY_TIMEOUT_MS: String(timeoutMs) };
}

/** The host probe (bash ⊕ python3) — facts only: names of key variables, booleans and versions; never a value. */
export function probeScript(plan: ModelPlan, accounts: readonly string[], policy: HandSpawnPolicy, claudeCommand: string): string {
  const homes = plan.runtime === 'codex' || (plan.runtime === 'eln' && plan.provider === CODEX_PROVIDER)
    ? accounts.map((a) => `${a}=${policy.codex.mirror}/${a === 'default' ? policy.codex.homeDefault : fill(policy.codex.homeNamed, { account: a })}`).join(' ')
    : '';
  const claudeCfg = plan.runtime === 'claude' && accounts[0] && accounts[0] !== 'default' ? fill(policy.claude.homeNamed, { account: accounts[0] }) : '';
  const vars: Record<string, string> = {
    HS_KEYS: keyEnvNames(policy).join(' '), HS_RUNTIME: plan.runtime, HS_CODEX_BIN: fill(policy.codex.pinBin, { version: policy.codex.pinVersion }),
    HS_CODEX_HOMES: homes, HS_CLAUDE_CMD: claudeCommand, HS_CLAUDE_CFG: claudeCfg,
    // agy: the one resolver's candidates (body-login.yaml · vendor build first) ⊕ its launch timeout — AGY-TAB-BIN-RESOLVER.
    ...(plan.runtime === 'agy' ? agyProbeVars() : {}),
  };
  return [
    ...Object.entries(vars).map(([k, v]) => `export ${k}=${shq(v)}`),
    "command -v python3 >/dev/null 2>&1 || { echo 'HANDSPAWN-PROBE-ERROR no python3 on the host'; exit 3; }",
    "python3 - <<'PY'",
    PROBE_PY,
    'PY',
    '',
  ].join('\n');
}

// The probe body. Reads JSON files and CLI answers on the host and prints only names / booleans / versions.
const PROBE_PY = String.raw`import json, os, platform, shutil, subprocess
E = os.environ; H = os.path.expanduser('~')
keys = E.get('HS_KEYS', '').split(); rt = E.get('HS_RUNTIME', ''); shell = E.get('SHELL') or '/bin/bash'
PATHX = ':'.join([H + '/.local/bin', '/opt/homebrew/bin', H + '/.local/share/elanous/bin', H + '/.bun/bin', '/usr/local/bin', E.get('PATH', '')])
def run(argv, env=None, t=25):
    try:
        r = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=t, env=env)
        return r.returncode, r.stdout
    except Exception:
        return None, ''
osn = platform.system().lower(); mem = 0
if osn == 'darwin':
    rc, o = run(['sysctl', '-n', 'hw.memsize'])
    mem = int((o or '0').strip() or 0) // 1048576 if rc == 0 else 0
else:
    try:
        for l in open('/proc/meminfo'):
            if l.startswith('MemTotal:'): mem = int(l.split()[1]) // 1024
    except Exception: pass
rc, o = run([shell, '-lc', 'env'])
names = set(l.split('=', 1)[0] for l in (o or '').split('\n') if '=' in l)
out = {'platform': 'darwin' if osn == 'darwin' else 'linux', 'home': H, 'cores': os.cpu_count() or 0, 'memMb': mem,
       'eln': os.access(H + '/.local/share/elanous/bin/eln', os.X_OK), 'shellKeyEnv': sorted(k for k in keys if k in names)}
clean = {k: v for k, v in E.items() if k not in keys and not k.startswith('HS_')}; clean['PATH'] = PATHX
if rt == 'eln' and out['eln']:
    rc, v = run([H + '/.local/share/elanous/bin/eln', '--version'], env=clean)
    if rc == 0: out['cliVersion'] = v.strip()
if rt == 'claude':
    cfg = E.get('HS_CLAUDE_CFG', ''); env2 = dict(clean)
    if cfg: env2['CLAUDE_CONFIG_DIR'] = H + '/' + cfg
    b = shutil.which(E.get('HS_CLAUDE_CMD', 'claude'), path=PATHX)
    c = {'bin': bool(b), 'loggedIn': None, 'authMethod': None, 'apiProvider': None, 'subscriptionType': None, 'settingsKeyEnv': [], 'apiKeyHelper': False}
    if b:
        rc, v = run([b, '--version'], env=env2)
        if rc == 0: out['cliVersion'] = v.strip()
        rc, o = run([b, 'auth', 'status', '--json'], env=env2)
        try:
            d = json.loads(o)
            c['loggedIn'] = d.get('loggedIn') if isinstance(d.get('loggedIn'), bool) else None
            for k in ('authMethod', 'apiProvider', 'subscriptionType'):
                c[k] = d.get(k) if isinstance(d.get(k), str) else None
        except Exception: pass
    try:
        s = json.load(open((H + '/' + cfg if cfg else H + '/.claude') + '/settings.json'))
        envs = s.get('env') if isinstance(s.get('env'), dict) else {}
        c['settingsKeyEnv'] = sorted(k for k in envs if k in keys); c['apiKeyHelper'] = bool(s.get('apiKeyHelper'))
    except Exception: pass
    out['claude'] = c
if rt == 'codex' or E.get('HS_CODEX_HOMES'):
    b = H + '/' + E.get('HS_CODEX_BIN', '')
    c = {'bin': os.access(b, os.X_OK), 'version': None, 'accounts': {}}
    if c['bin'] and rt == 'codex':
        rc, o = run([b, '--version'], env=clean)
        lines = [l for l in (o or '').strip().split('\n') if l.strip()]
        if rc == 0: out['cliVersion'] = o.strip()
        c['version'] = lines[-1][:80] if lines else None
    for pair in E.get('HS_CODEX_HOMES', '').split():
        a, rel = pair.split('=', 1); d = H + '/' + rel
        row = {'home': os.path.isdir(d), 'tokens': False, 'apiKey': False}
        try:
            j = json.load(open(d + '/auth.json')); t = j.get('tokens') or {}
            row['tokens'] = isinstance(t.get('access_token'), str) and len(t.get('access_token')) > 0
            row['apiKey'] = isinstance(j.get('OPENAI_API_KEY'), str) and len(j.get('OPENAI_API_KEY')) > 0
        except Exception: pass
        c['accounts'][a] = row
    out['codex'] = c
if rt == 'agy':
    gui = False
    if osn == 'darwin':
        rc, o = run(['launchctl', 'print', 'gui/%d' % os.getuid()], t=10); gui = rc == 0
    # The ACP resolver's walk (AGY-BIN-GATEKEEPER): candidates in policy order · a copy whose --version does not answer within the
    # launch timeout is Gatekeeper-held (stuck at _dyld_start) — killed, skipped, reported · the first that answers is the one launched.
    t = max(1, int(E.get('HS_AGY_TIMEOUT_MS', '8000'))) / 1000.0; pick = None; held = []
    for c in E.get('HS_AGY_BINS', '').split():
        p = os.path.expanduser(c)
        if not os.path.isabs(p) or not os.access(p, os.X_OK): continue
        try:
            # Split the existing launch budget. A CLI waiting on stdin can finish on EOF;
            # report the timing, since a slow startup can look the same.
            with subprocess.Popen([p, '--version'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  text=True, stderr=subprocess.DEVNULL, env=clean) as child:
                after_eof = False
                try:
                    child.wait(timeout=t / 2)
                except subprocess.TimeoutExpired:
                    after_eof = True
                try:
                    version, _ = child.communicate(timeout=t / 2)
                except subprocess.TimeoutExpired:
                    child.kill(); child.wait(); raise
                if child.returncode == 0 and version.strip():
                    pick = p; out['cliVersion'] = version.strip(); out['versionAfterEof'] = after_eof; break
        except subprocess.TimeoutExpired:
            held.append(p)
        except Exception: pass
    out['agy'] = {'bin': pick is not None, 'path': pick, 'held': held, 'guiSession': gui}
print('HANDSPAWN-PROBE ' + json.dumps(out))`;

/** The seat-folder script (one ssh): hand folders (kit hand-workspace) ⊕ wrapper ⊕ launch line ⊕ seat files ⊕ trust rows. */
export function prepScript(input: { dir: string; hqRoot: string; ensure: string; wrapper: string; launch: string; files: ReadonlyArray<{ name: string; text: string }>;
  runtime: SpawnRuntime; home: string; claudeCfg?: string; agyTrustFile?: string; codexSeatHome?: { readonly dir: string; readonly account: string; readonly links: readonly string[] } }): string {
  const d = input.dir;
  const { liveHqMailPolicy } = require('../remote-hand/hq-mail-policy.js') as typeof import('../remote-hand/hq-mail-policy.js');
  const lines = [
    `D=${shq(d)}`,
    'mkdir -p "$D/.hq-bin" || { echo "HANDSPAWN-PREP-ERROR seat folder"; exit 3; }',
    `${input.ensure} || { echo "HANDSPAWN-PREP-ERROR hand workspace ensure"; exit 3; }`,
    'cd "$D/.hq-bin" || exit 3',
    `printf '%s' ${shq(input.wrapper)} > .eln.new && chmod 755 .eln.new && mv -f .eln.new eln && cp -p eln elanous || { echo "HANDSPAWN-PREP-ERROR wrapper"; exit 4; }`,
    // python3 is also used for runtime trust below. Older installations may lack this command.
    `python3 - "$HOME/.local/share/elanous/bin/eln" "\${D%/*}" <<'PY' >/dev/null 2>&1 || true`,
    'import subprocess, sys',
    `subprocess.run([sys.argv[1], 'hand', 'wrapper-refresh', '--seats-root', sys.argv[2]], timeout=${liveHqMailPolicy().connectTimeoutMs / 1000})`,
    'PY',
    `printf '%s' ${shq(input.launch)} > launch.sh && chmod 755 launch.sh || { echo "HANDSPAWN-PREP-ERROR launch"; exit 4; }`,
    'rm -f spawn-gate',
    ...input.files.map((f) => `printf '%s' ${shq(f.text)} > "$D"/${shq(f.name)} || { echo "HANDSPAWN-PREP-ERROR ${f.name}"; exit 4; }`),
  ];
  if (input.codexSeatHome) {
    // The hand's own CODEX_HOME (one app-server daemon per home — its env is this hand's) with the account's login linked in.
    const c = input.codexSeatHome;
    lines.push(`CH=${shq(c.dir)}; AH=${shq(c.account)}`,
      'mkdir -p "$CH" || { echo "HANDSPAWN-PREP-ERROR codex seat home"; exit 4; }',
      `for f in ${c.links.map(shq).join(' ')}; do if [ -e "$AH/$f" ]; then ln -sfn "$AH/$f" "$CH/$f" || exit 4; fi; done`,
      '[ -e "$CH/auth.json" ] || { echo "HANDSPAWN-PREP-ERROR codex seat home has no login"; exit 4; }');
  }
  if (input.runtime === 'claude') {
    // The trust dialog would stop the first turn: projects[<seat dir>].hasTrustDialogAccepted in the CLI's own state file.
    const state = input.claudeCfg ? `${input.claudeCfg}/.claude.json` : `${input.home}/.claude.json`;
    lines.push(`python3 - "$D" ${shq(state)} <<'PY' || { echo "HANDSPAWN-PREP-ERROR claude trust"; exit 4; }`,
      'import json, os, sys', 'd, p = sys.argv[1], sys.argv[2]',
      'j = json.load(open(p)) if os.path.exists(p) else {}',
      "j.setdefault('projects', {}).setdefault(d, {})['hasTrustDialogAccepted'] = True",
      "json.dump(j, open(p + '.hs-tmp', 'w'), indent=2); os.replace(p + '.hs-tmp', p)", 'PY');
  }
  if (input.runtime === 'agy' && input.agyTrustFile) {
    lines.push(`python3 - "$D" ${shq(`${input.home}/${input.agyTrustFile}`)} <<'PY' || { echo "HANDSPAWN-PREP-ERROR agy trust"; exit 4; }`,
      'import json, os, sys', 'd, p = sys.argv[1], sys.argv[2]',
      'os.makedirs(os.path.dirname(p), exist_ok=True)',
      'j = json.load(open(p)) if os.path.exists(p) else {}',
      "t = j.setdefault('trustedWorkspaces', [])", 'd in t or t.append(d)',
      "json.dump(j, open(p + '.hs-tmp', 'w'), indent=2); os.replace(p + '.hs-tmp', p)", 'PY');
  }
  lines.push('bash -n eln || { echo "HANDSPAWN-PREP-ERROR wrapper syntax"; exit 5; }', 'echo HANDSPAWN-PREP-OK', '');
  return lines.join('\n');
}

const runtimeOfKind = (kind: string): SpawnRuntime => (kind === 'codex' ? 'codex' : kind === 'claude' || kind === 'claude-code' ? 'claude' : kind === 'agy' ? 'agy' : 'eln');

/** The hands that sit on a host now: live panes (els) · registry rows when els does not answer. */
export function handsOnHost(host: string, panes: readonly PaneRow[] | null, rows: ReturnType<SpawnDeps['registry']['rows']>, match: readonly string[]): HostHand[] {
  if (panes) return distinctPanes(panes).filter((p) => p.host === host && matchesHand(p.seat, match)).map((p) => ({ seat: p.seat.toUpperCase(), runtime: runtimeOfKind(p.kind) }));
  return rows.filter((r) => r.host === host && matchesHand(r.address, match)).map((r) => ({ seat: r.address, runtime: runtimeOfKind(r.runtime ?? 'eln') }));
}

export function takenSeats(rows: ReturnType<SpawnDeps['registry']['rows']>, federationText: string | null): Set<string> {
  const taken = new Set<string>();
  for (const r of rows) { taken.add(r.address.toUpperCase()); for (const a of r.aliases ?? []) taken.add(a.toUpperCase()); }
  if (federationText) {
    try {
      const doc = parse(federationText) as { seats?: Record<string, unknown> } | null;
      for (const s of Object.keys(doc?.seats ?? {})) taken.add(s.toUpperCase());
    } catch { /* unreadable: the registry rows still guard */ }
  }
  return taken;
}

/** `eln hand spawn` — one remote hand, checked, opened, registered and claiming. */
export async function spawnHand(opts: SpawnOptions, policy: HandSpawnPolicy, hands: HandsModels, deps: SpawnDeps, wrapperOf: (seat: string, platform: 'darwin' | 'linux') => string,
  ensureOf: (seat: string, hqRoot: string) => string): Promise<SpawnResult> {
  if (canaryProbeHeld(deps.canaryRoot ?? effectiveInstanceRoot(), opts.host)) {
    const why = 'canary probe hold';
    return { host: opts.host, model: opts.model, outcome: 'refused', refusals: [why], notes: [], steps: [], line: 'refused · ' + why };
  }
  let canary: Canary | undefined;
  let outcome: SpawnOutcome = 'failed';
  try {
    const result = await attempt(opts, policy, hands, deps, wrapperOf, ensureOf, build => { canary = build; });
    outcome = result.outcome;
    return result;
  } finally {
    if (deps.healthRoot && !opts.dryRun && Object.hasOwn(policy.models, opts.model))
      finishAttempt(deps.healthRoot, opts.model, outcome, canary);
  }
}

async function attempt(opts: SpawnOptions, policy: HandSpawnPolicy, hands: HandsModels, deps: SpawnDeps,
  wrapperOf: Parameters<typeof spawnHand>[4], ensureOf: Parameters<typeof spawnHand>[5],
  onCanary: (build: Canary) => void): Promise<SpawnResult> {
  const steps: string[] = []; const notes: string[] = [];
  const startedAt = deps.now();
  const base = { host: opts.host, model: opts.model };
  const step = (s: string) => { steps.push(s); deps.log(`hand spawn: ${s}`); };
  const canaryRefusal = () => ({ ...base, outcome: 'refused' as const, refusals: ['canary probe hold'], notes, steps, line: `refused ${opts.host} · canary probe hold` });
  if (deps.healthRoot && canaryProbeHeld(deps.healthRoot, opts.host)) return canaryRefusal();
  let plan: ModelPlan;
  try { plan = resolveModel(opts.model, policy, hands, opts.runtime); } catch (e) {
    const r = e instanceof Error ? e.message : String(e);
    return { ...base, outcome: 'refused', refusals: [r], notes, steps, line: `refused · ${r}` };
  }
  if (opts.spot) {
    const pin = deps.handRelay?.(opts.host);
    if (plan.runtime !== 'eln' || !pin?.url || !pin.backend) {
      const why = plan.runtime !== 'eln' ? 'Spot hands require the eln runtime' : pin?.why ?? 'Hand relay unavailable';
      return { ...base, outcome: 'refused', refusals: [why], notes, steps, line: 'refused · ' + why };
    }
    const { HQ_RELAY_REF_PREFIX } = await import('../../llm/brain-relay/policy.js');
    plan = { ...plan, provider: 'auto', modelId: HQ_RELAY_REF_PREFIX + pin.backend };
    opts = { ...opts, account: undefined };
    step('HQ hand relay · ' + plan.modelId);
  }
  const rows = deps.registry.rows();
  const fedText = deps.federation.read();
  const taken = takenSeats(rows, fedText);
  const seat = (opts.name ?? nextHandName(plan.prefix, plan.pad, taken)).trim().toUpperCase();
  const panes = await deps.panes();
  const held = heldHand(seat, panes);
  if (held) return { ...base, seat, outcome: 'refused', refusals: [held], notes, steps, line: held };
  const requested = opts.account ?? (plan.runtime === 'codex' ? 'auto' : 'default');
  const accounts = plan.runtime === 'codex' ? codexAccountCandidates(requested, deps.codexAccountOrder(), deps.paceById())
    : plan.runtime === 'claude' ? [requested]
      : plan.runtime === 'eln' && plan.provider === CODEX_PROVIDER && opts.account && opts.account !== 'auto' ? [opts.account] : [];
  // ① probe — one ssh, facts only
  const probe = deps.run([...SSH, opts.host, 'bash', '-s'], probeScript(plan, accounts, policy, hands.claude?.command ?? 'claude'), 90_000);
  const facts: ProbeFacts | null = probe.status === 0 ? parseProbe(probe.stdout) : null;
  step(`probe ${opts.host}: ${facts ? `${facts.platform} · cores ${facts.cores} · memory ${facts.memMb} MB` : `failed (${short(probe.stderr || probe.stdout || `exit ${probe.status}`, 100)})`}`);
  if (facts?.versionAfterEof) step('CLI version answered after stdin EOF; check for an input wait or slow startup');
  const onHost = handsOnHost(opts.host, panes, rows, policy.hostCap.match);
  if (!panes) return { ...base, outcome: 'refused', refusals: ['live els panes unavailable'], notes, steps, line: 'refused · live els panes unavailable' };
  // ② preflight — refuse with one line each, nothing opened
  const verdict: PreflightVerdict = preflight({
    seat, host: opts.host, plan, accounts, hostDeclared: deps.elsTarget(opts.host), taken,
    facts, ...(facts ? {} : { probeError: short(probe.stderr || probe.stdout || `exit ${probe.status}`, 100) }), hands: onHost,
    ...((): { relayHost?: { why: string } } => {
      // SPOT-ONBOARD-ONE-DEFINITION: one onboarding definition (src/kit/onboard-done) · unreadable = permanent (today's checks)
      try { const od = require('../onboard-done/index.js') as typeof import('../onboard-done/index.js'); const k = od.liveOnboardKind(opts.host); return k.kind === 'relay' ? { relayHost: { why: k.why } } : {}; } catch { return {}; }
    })(),
  }, policy);
  notes.push(...verdict.notes);
  const account = verdict.account ?? (plan.runtime === 'claude' ? requested : plan.provider === 'auto' ? opts.account : undefined);
  const who = { ...base, seat, runtime: plan.runtime, ...(account ? { account } : {}) };
  if (!verdict.ok) {
    step(`preflight refused (${verdict.refusals.length})`);
    return { ...who, outcome: 'refused', refusals: verdict.refusals, notes, steps, line: `refused ${seat}@${opts.host} · ${verdict.refusals[0]}${verdict.refusals.length > 1 ? ` (+${verdict.refusals.length - 1})` : ''}` };
  }
  step('preflight ok');
  const f = facts!;
  const dir = `${f.home}/${hqDirName()}/seats/${seat}`;
  const hqRoot = `${f.home}/${hqDirName()}`;
  const offload = hqOffloadShimDir(opts.host, f.home, deps.offload);
  let offloadShimDir = offload.dir;
  if (offload.note) { notes.push(offload.note); deps.log(`hand spawn: ${offload.note}`); }
  if (offloadShimDir) {
    const probeShim = deps.run([...SSH, opts.host, 'test', '-d', shq(offloadShimDir)]);
    if (probeShim.status !== 0) {
      const note = probeShim.status === 1
        ? `offload shim missing at ${offloadShimDir} (heavy-offload.yaml paths.shim_dir); install shims on ${opts.host}`
        : `offload shim check failed on ${opts.host} (heavy-offload.yaml paths.shim_dir); check ssh and retry`;
      notes.push(note); deps.log(`hand spawn: ${note}`); offloadShimDir = undefined;
    }
  }
  const launchInput = { seat, host: opts.host, dir, home: f.home, platform: f.platform, plan, ...(account ? { account } : {}), ...(hands.claude ? { claude: hands.claude } : {}), ...(f.agy?.path ? { agyBin: f.agy.path } : {}), ...(offloadShimDir ? { offloadShimDir } : {}) };
  const said = deps.bodySeats?.(opts.host);
  if (said) Object.assign(launchInput, { bodySeats: said });
  const launch = plan.runtime === 'agy'
    ? launchScript(launchInput, { ...policy, prompt: '' }).replace(" -i ''", '')
    : launchScript(launchInput, policy);
  if (opts.dryRun) {
    return { ...who, outcome: 'dry-run', refusals: [], notes, steps, launch,
      line: `dry-run ${seat}@${opts.host} · ${opts.model}${account ? ` · ${account}` : ''} · ${verdict.cap?.line ?? ''}` };
  }
  if (deps.healthRoot) {
    const version = typeof f.cliVersion === 'string' ? f.cliVersion.trim() : '';
    const valid = /^[^\x00-\x1f\x7f]{1,160}$/.test(version) && /\d+\.\d+/.test(version);
    const claim = valid ? reserve(deps.healthRoot, plan.runtime, version) : 'unknown';
    const state = typeof claim === 'string' ? claim : 'canary';
    if (typeof claim !== 'string') onCanary(claim);
    step(`CLI ${plan.runtime} ${valid ? version : '?'}: ${state}`);
    if (state === 'busy' || state === 'unknown') {
      const why = state === 'busy' ? 'CLI canary in progress; retry after it finishes' : 'CLI version unavailable; check --version with stdin closed';
      return { ...who, outcome: 'refused', refusals: [why], notes, steps, line: `refused ${seat}@${opts.host} · ${why}` };
    }
  }
  // ②b HAND-ENV-VIA-ELN-SECRET — the vault items this body needs, leased to the host from HQ (values never printed) · a failed supply
  //    is a refusal before anything is written there.
  for (const item of policy.secrets.items[plan.runtime]) {
    const r = deps.run([deps.elnBin, 'secret', 'supply', item, '--to', `host:${opts.host}`, '--ttl', policy.secrets.ttl, '--json'], undefined, 120_000);
    if (r.status !== 0) {
      // A vault or transport failure can include sensitive diagnostics. Report only trusted metadata.
      const why = r.status === null ? 'process did not return an exit code' : `exit ${r.status}`;
      step(`secret ${item} not supplied`);
      return { ...who, outcome: 'refused', refusals: [`eln secret supply ${item} → host:${opts.host} failed (${why})`], notes, steps, line: `refused ${seat}@${opts.host} · secret ${item} not supplied` };
    }
    step(`secret ${item} → host:${opts.host} (lease ${policy.secrets.ttl})`);
  }
  // ③ seat folder ⊕ wrapper ⊕ launch line ⊕ seat files (one ssh)
  const claudeCfg = plan.runtime === 'claude' ? claudeConfigDir(f.home, account, policy) : undefined;
  const prep = deps.run([...SSH, opts.host, 'bash', '-s'], prepScript({
    dir, hqRoot, ensure: ensureOf(seat, hqRoot), wrapper: wrapperOf(seat, f.platform), launch, files: seatFiles(seat, plan.runtime, policy),
    runtime: plan.runtime, home: f.home, ...(claudeCfg ? { claudeCfg } : {}), ...(plan.runtime === 'agy' ? { agyTrustFile: policy.agy.trustFile } : {}),
    ...(plan.runtime === 'codex' ? { codexSeatHome: { dir: `${dir}/${policy.codex.seatHome}`, account: codexHome(f.home, account ?? 'default', policy), links: policy.codex.seatHomeLinks } } : {}),
  }), 60_000);
  if (prep.status !== 0 || !prep.stdout.includes('HANDSPAWN-PREP-OK')) {
    const why = short(prep.stdout.split('\n').find((l) => l.startsWith('HANDSPAWN-PREP-ERROR')) ?? (prep.stderr || `exit ${prep.status}`), 120);
    step(`seat folder failed: ${why}`);
    return { ...who, outcome: 'failed', refusals: [`seat folder on ${opts.host}: ${why}`], notes, steps, line: `failed ${seat}@${opts.host} · seat folder: ${why}` };
  }
  step(`seat folder ${dir} (wrapper · launch · ${seatFiles(seat, plan.runtime, policy).map((x) => x.name).join(' · ') || 'no seat file'})`);
  // ④ els new — a dropped remote els is retried
  const shell = f.platform === 'linux' ? '/bin/bash' : '/bin/zsh';
  let address: string | undefined; let lastErr = '';
  for (let attempt = 1; attempt <= policy.retry.attempts; attempt++) {
    if (attempt > 1) { const s = backoffSec(attempt, policy); step(`els new retry ${attempt}/${policy.retry.attempts} in ${s}s (${short(lastErr, 80)})`); await deps.sleep(s * 1000); }
    if (deps.healthRoot && canaryProbeHeld(deps.healthRoot, opts.host)) return canaryRefusal();
    if (canaryProbeHeld(deps.canaryRoot ?? effectiveInstanceRoot(), opts.host)) {
      const why = 'canary probe hold';
      return { ...who, outcome: 'refused', refusals: [why], notes, steps, launch, line: `refused ${seat}@${opts.host} · ${why}` };
    }
    const made = deps.run([deps.elsBin, 'new', '--host', opts.host, '--ws', policy.space, '--cwd', dir, '--title', seat, '--', shell, '-l', `${dir}/.hq-bin/launch.sh`], undefined, 60_000);
    if (made.status === 0) {
      try {
        const out = JSON.parse(made.stdout.trim().split('\n').pop() ?? '') as { address?: unknown };
        if (typeof out.address === 'string') { address = out.address.startsWith(`${opts.host}:`) ? out.address : `${opts.host}:${out.address}`; break; }
        lastErr = 'els new gave no pane';
      } catch { lastErr = 'els new answer unreadable'; }
      break;
    }
    lastErr = (made.stderr || made.stdout || `exit ${made.status}`).trim();
    if (!isTransient(lastErr, policy)) break;
  }
  if (!address) {
    step(`els new failed: ${short(lastErr, 100)}`);
    return { ...who, outcome: 'failed', refusals: [`els new on ${opts.host}: ${short(lastErr, 120)}`], notes, steps, launch, line: `failed ${seat}@${opts.host} · els new: ${short(lastErr, 100)}` };
  }
  step(`els new ${address}`);
  const closePane = (why: string) => {
    const r = deps.run([deps.elsBin, 'pane', 'close', address!], undefined, 30_000);
    step(`pane closed (${why})${r.status === 0 ? '' : ` — close exit ${r.status}: ${short(r.stderr, 80)}`}`);
  };
  // ⑤ the gate file — the launch line ran (and, for Claude, the keychain login is a subscription)
  let gate = '';
  for (let waited = 0; waited <= policy.firstTurn.gateWaitSec; waited += policy.firstTurn.gatePollSec) {
    const g = deps.run([...SSH, opts.host, 'cat', gateFile(dir)], undefined, 20_000);
    if (g.status === 0 && g.stdout.trim()) { gate = g.stdout.trim(); break; }
    await deps.sleep(policy.firstTurn.gatePollSec * 1000);
  }
  if (!gate.startsWith('ok')) {
    const why = gate ? gate.replace(/^refused\s*/, '') : `no gate file in ${policy.firstTurn.gateWaitSec}s — the launch line never ran`;
    closePane('gate');
    return { ...who, address, outcome: gate ? 'refused' : 'failed', refusals: [why], notes, steps, launch, line: `${gate ? 'refused' : 'failed'} ${seat}@${opts.host} · ${short(why, 140)}` };
  }
  step('gate ok');
  let judge: import('./screen-judge.js').ScreenJudge | undefined;
  // ⑥ screen: paid credits are never touched, including after a first-run transition.
  if (policy.firstTurn.refuseScreen.length || plan.runtime === 'agy') {
    const doc = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/hand-tab-screen.yaml'), 'utf8')) as {
      first_run: { max_transitions: number; prompt_signatures: string[]; screens: Record<string, { signatures: string[]; requires?: string[]; keys: string[] }>; judge?: unknown };
    };
    const firstRun = doc.first_run;
    if (!firstRun || !Number.isInteger(firstRun.max_transitions) || firstRun.max_transitions < 1 || !Array.isArray(firstRun.prompt_signatures) || !firstRun.screens) throw new Error('hand-tab-screen: invalid first_run policy');
    const sj = await import('./screen-judge.js');
    const judgePolicy = sj.parseScreenJudgePolicy(firstRun.judge);
    judge = new sj.ScreenJudge(judgePolicy, deps.screenJudge?.(judgePolicy) ?? {}, firstRun.prompt_signatures);
    let lastScreen: string | null = null;
    let stable = 0;
    let waits = 0;
    const keyed = new Set<string>(); // screen hashes the judge already sent keys to — never twice (r1: a slow redraw got Enter ×8)
    await deps.sleep(policy.firstTurn.screenAfterSec * 1000);
    let transitions = 0;
    let pendingScreen: string | undefined;
    let pendingReads = 0;
    for (;;) {
      const screen = await deps.readScreen(address);
      const cls = screen ? deps.screenClass(screen) : null;
      if (cls && policy.firstTurn.refuseScreen.includes(cls)) {
        closePane(`screen ${cls}`);
        return { ...who, address, outcome: 'refused', refusals: [`the first screen is ${cls} — the hand would not run on the subscription`], notes, steps, launch, line: `refused ${seat}@${opts.host} · screen ${cls}` };
      }
      if (plan.runtime !== 'agy') {
        step(`screen ${screen === null ? 'unread' : cls ?? 'ok'}`);
        break;
      }
      const lines = screen?.split(/\r?\n/).map(line => line.trim()) ?? [];
      const selection = lines.some(line => /^(?:❯|›)\s*\S/.test(line));
      const match = screen ? Object.entries(firstRun.screens).find(([, rule]) => rule.signatures.some(s => screen.includes(s)) && (!rule.requires || rule.requires.some(s => screen.includes(s)))) : undefined;
      const screenGroup = match?.[0].replace(/-(?:yes-selected|no-selected|unknown)$/, '');
      // A banner is not authority to accept the selected option on a different dialog.
      const safeSelection = screenGroup === 'first-run-data-collection' &&
        lines.filter(line => line.includes('?')).every(line => match?.[1].requires?.some(s => line.includes(s)));
      const unsafeDialog = (selection && !safeSelection) ||
        (screenGroup === 'first-run-onboarding' && (!screen?.includes('Press Enter to continue') || lines.some(line => line.includes('?'))));
      if (unsafeDialog) {
        const why = `first-run-stuck: ${short(screen?.split('\n')[0] ?? 'screen unread', 120)} — inspect the pane and retry`;
        step(why); closePane('first-run-stuck');
        return { ...who, address, outcome: 'refused', refusals: [why], notes, steps, launch, line: `refused ${seat}@${opts.host} · ${why}` };
      }
      if (match && screenGroup === pendingScreen && ++pendingReads < firstRun.max_transitions) {
        await deps.sleep(policy.firstTurn.screenAfterSec * 1000);
        continue;
      }
      if (match && screenGroup !== pendingScreen && match[1].keys.length > 0 && transitions < firstRun.max_transitions) {
        const [name, rule] = match;
        step(`screen ${name}`);
        const sent = deps.run([deps.elsBin, 'pane', 'send-keys', address, ...rule.keys], undefined, 60_000);
        if (sent.status !== 0) { closePane(`screen ${name}`); return { ...who, address, outcome: 'failed', refusals: [`first-run key send failed: ${name}`], notes, steps, launch, line: `failed ${seat}@${opts.host} · first-run key send` }; }
        transitions++;
        pendingScreen = screenGroup;
        pendingReads = 0;
        await deps.sleep(policy.firstTurn.screenAfterSec * 1000);
        continue;
      }
      const stuck = (detail: string) => {
        const why = `first-run-stuck: ${detail}${short(screen?.split('\n')[0] ?? 'screen unread', 120)} — inspect the pane and retry`;
        step(why); closePane('first-run-stuck');
        return { ...who, address, outcome: 'refused' as const, refusals: [why], notes, steps, launch, line: `refused ${seat}@${opts.host} · ${why}` };
      };
      if (match || !screen || selection) return stuck('');
      // HAND-SCREEN-SELF-HEAL: no rule matched — the judge (seed → cache → cheap LLM) reads the screen; no verdict → structural.
      stable = screen === lastScreen ? stable + 1 : 1;
      lastScreen = screen;
      const danger = sj.dangerIn(screen, judgePolicy);
      if (danger && !screen.split(/\r?\n/).some(l => firstRun.prompt_signatures.includes(l.trim()))) return stuck(`danger «${danger}» · `);
      if (keyed.has(sj.screenHash(screen))) {
        // Keys already went to this exact screen: wait for it to change (one send per screen hash) — never resend.
        if (++waits > firstRun.max_transitions) return stuck('screen unchanged after keys · ');
        await deps.sleep(policy.firstTurn.screenAfterSec * 1000);
        continue;
      }
      const verdict = await judge.judge(screen);
      if (!verdict) {
        if (stable >= judgePolicy.stableReads) { step(`screen judge ready (structural · unchanged ${stable} reads · llm calls ${judge.llmCalls})`); break; }
        if (++waits > firstRun.max_transitions) return stuck('no verdict · ');
        await deps.sleep(policy.firstTurn.screenAfterSec * 1000);
        continue;
      }
      step(`screen judge ${verdict.state} (${verdict.source})${verdict.keys.length ? ` keys ${verdict.keys.join(' ')}` : ''}${verdict.why ? ` · ${short(verdict.why, 80)}` : ''}`);
      if (verdict.state === 'ready' || (verdict.state === 'banner' && verdict.keys.length === 0)) break;
      if (verdict.state === 'busy') {
        if (++waits > firstRun.max_transitions) return stuck('busy · ');
        await deps.sleep(policy.firstTurn.screenAfterSec * 1000);
        continue;
      }
      if ((verdict.state === 'consent' || verdict.state === 'banner') && verdict.keys.length > 0 && transitions < firstRun.max_transitions) {
        const sent = deps.run([deps.elsBin, 'pane', 'send-keys', address, ...verdict.keys], undefined, 60_000);
        if (sent.status !== 0) { closePane('screen judge'); return { ...who, address, outcome: 'failed', refusals: [`first-run key send failed: judge ${verdict.state}`], notes, steps, launch, line: `failed ${seat}@${opts.host} · first-run key send` }; }
        transitions++;
        keyed.add(verdict.hash);
        pendingScreen = undefined;
        await deps.sleep(policy.firstTurn.screenAfterSec * 1000);
        continue;
      }
      return stuck(`${verdict.state} · `);
    }
  }
  // eln and agy start without a prompt; type it only after checking the screen.
  if (plan.runtime === 'eln' || plan.runtime === 'agy') {
    const first = fill(policy.prompt, { seat, model: plan.word, host: opts.host, account: account ? ` · 계정 ${account}` : '' }).trim();
    const typed = deps.run([deps.elsBin, 'do', address, first], undefined, 60_000);
    step(typed.status === 0 ? 'first line typed' : `first line not typed (els do exit ${typed.status}: ${short(typed.stderr || typed.stdout, 80)})`);
    if (typed.status !== 0) {
      closePane('first line');
      return { ...who, address, outcome: 'failed', refusals: ['first line not typed'], notes, steps, launch, line: `failed ${seat}@${opts.host} · first line not typed` };
    }
    if (judge) { const n = judge.promote(); if (n) step(`screen judge cache +${n}`); }
  }
  // ⑦ registry row ⊕ federation.yaml ⊕ lint (all or nothing)
  const target = `els:${address.slice(opts.host.length + 1)}`;
  try { deps.registry.bind(seat, opts.host, target, registryRuntime(plan.runtime), plan.runtime === 'eln'); step(`registry ${seat} → ${opts.host} ${target}`); }
  catch (e) { closePane('registry'); return { ...who, address, outcome: 'failed', refusals: [`registry: ${short(String(e), 120)}`], notes, steps, launch, line: `failed ${seat}@${opts.host} · registry` }; }
  // Re-read right before the write: a spawn takes minutes, and another spawn (or a person) may have written the file since the
  // start — writing the copy read at the start would drop their seat (12-02 live: two respawn batches ran at once).
  const fedNow = deps.federation.read();
  if (fedNow !== null) {
    const before = await deps.federation.lint();
    let next: string;
    try { next = federationWithHand(fedNow, seat, federationDecl(plan, opts.host), policy.space); } catch (e) {
      deps.registry.remove(seat); closePane('federation');
      return { ...who, address, outcome: 'failed', refusals: [`federation.yaml: ${short(String(e), 120)}`], notes, steps, launch, line: `failed ${seat}@${opts.host} · federation.yaml` };
    }
    deps.federation.write(next);
    const after = await deps.federation.lint();
    const fresh = newLintErrors(before, after);
    if (fresh.length) {
      deps.federation.write(fedNow); deps.registry.remove(seat); closePane('lint');
      return { ...who, address, outcome: 'failed', refusals: fresh.map((m) => `federation lint: ${m}`), notes, steps, launch, line: `failed ${seat}@${opts.host} · federation lint ${fresh.length} new error` };
    }
    const errors = after.filter((x) => x.level === 'error').length;
    step(`federation.yaml seats.${seat} ⊕ spaces.${policy.space} · lint ${errors} error${errors ? ' (none new)' : ''}`);
  } else notes.push('no federation.yaml — declaration skipped');
  // ⑧ the first claim
  const waitMin = opts.claimWaitMin ?? policy.firstTurn.claimWaitMin;
  let claim: { cell: string; ts: string } | null = null;
  for (let waited = 0; waitMin > 0 && waited <= waitMin * 60; waited += policy.firstTurn.claimPollSec) {
    claim = firstClaim(deps.workEvents(startedAt), seat, startedAt);
    if (claim) break;
    await deps.sleep(policy.firstTurn.claimPollSec * 1000);
  }
  if (claim) step(`first claim ${claim.cell} at ${claim.ts}`); else if (waitMin > 0) step(`no claim in ${waitMin} min`);
  const outcome: SpawnOutcome = claim || waitMin === 0 ? 'spawned' : 'spawned-no-claim';
  return { ...who, address, claim, outcome, refusals: [], notes, steps, launch,
    line: `${outcome} ${seat}@${opts.host} · ${opts.model}${account ? ` · ${account}` : ''} · ${address}${claim ? ` · claimed ${claim.cell}` : waitMin > 0 ? ` · no claim in ${waitMin} min` : ''}` };
}

export interface StopOptions { readonly seat: string; readonly now?: boolean; readonly keepDeclaration?: boolean }
export interface StopResult { readonly outcome: 'stopped' | 'refused' | 'failed'; readonly seat: string; readonly host?: string; readonly address?: string; readonly released?: string; readonly steps: readonly string[]; readonly line: string }

/** `eln hand stop` — at the turn boundary (a WORKING pane is refused unless --now): give the open cell back, close the pane, drop the
 *  registry row and the federation.yaml declaration. */
export async function stopHand(opts: StopOptions, policy: HandSpawnPolicy, deps: SpawnDeps): Promise<StopResult> {
  const seat = opts.seat.trim().toUpperCase(); const steps: string[] = [];
  const step = (s: string) => { steps.push(s); deps.log(`hand stop: ${s}`); };
  const row = deps.registry.rows().find((r) => r.address.toUpperCase() === seat);
  if (!row?.host || !row.target?.startsWith('els:')) return { outcome: 'refused', seat, steps, line: `refused ${seat} · no els registry row (host · els target) — not a spawned remote hand` };
  const address = `${row.host}:${row.target.slice(4)}`;
  const panes = await deps.panes();
  const pane = panes?.find((p) => p.address === address);
  if (pane?.working && !opts.now) return { outcome: 'refused', seat, host: row.host, address, steps, line: `refused ${seat} · mid-turn (WORKING) — stop at the turn boundary: rerun when idle, or --now` };
  let released: string | undefined;
  // An unreleased claim remains open regardless of its age.
  const open = openCellOf(deps.workEvents(0), seat);
  if (open) {
    try {
      released = await deps.releaseCell(seat, open);
    } catch (e) {
      released = `release failed: ${short(String(e), 80)}`;
    }
    step(`cell ${open}: ${released}`);
    if (released !== 'released' && released !== 'already-released (unchanged)') {
      return {
        outcome: 'failed',
        seat,
        host: row.host,
        address,
        released,
        steps,
        line: `failed ${seat}@${row.host} · cell ${open}: ${released}`,
      };
    }
  }
  if (pane || panes === null) {
    const r = deps.run([deps.elsBin, 'pane', 'close', address], undefined, 30_000);
    step(r.status === 0 ? `pane closed ${address}` : `pane close exit ${r.status}: ${short(r.stderr || r.stdout, 80)}`);
  } else step(`pane ${address} already gone`);
  deps.registry.remove(seat); step('registry row removed');
  if (!opts.keepDeclaration) {
    const text = deps.federation.read();
    if (text !== null) {
      const before = await deps.federation.lint();
      deps.federation.write(federationWithoutHand(text, seat, policy.space));
      const fresh = newLintErrors(before, await deps.federation.lint());
      if (fresh.length) { deps.federation.write(text); step(`federation.yaml kept (removal → ${fresh.length} new lint error)`); }
      else step(`federation.yaml seats.${seat} removed`);
    }
  }
  return { outcome: 'stopped', seat, host: row.host, address, ...(released ? { released } : {}), steps, line: `stopped ${seat}@${row.host}${open ? ` · cell ${open} ${released}` : ''}` };
}

// ── live deps ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const liveRun: SpawnDeps['run'] = (argv, stdin, timeoutMs = 60_000) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, ...(stdin !== undefined ? { input: stdin } : {}) });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? (r.error ? r.error.message : '')) };
};

/** The live dependencies — run on HQ (the registry, federation.yaml and fed-state live there). */
export async function liveSpawnDeps(opts: { hq?: string; log?: (line: string) => void } = {}): Promise<SpawnDeps> {
  const { resolveSeatStateRoot, bindRemoteSeatRow, removeSeatRegistryRows } = await import('../../loops/msg-wake.js');
  const { readSeatRegistry, seatRegistryPath } = await import('../../loops/seat-registry.js');
  const { installedBin } = await import('../../instance/cli-bin.js');
  const stateRoot = resolveSeatStateRoot();
  const registryFile = seatRegistryPath(stateRoot);
  const { federation } = await import('../../els/federation-client.js');
  const wc = await import('../../els/workspace-config.js');
  const { homedir } = await import('node:os');
  const fedFile = (): string | undefined => { try { return wc.findWorkspaceFile(process.cwd(), homedir()); } catch { return undefined; } };
  const { acquireLockSync } = await import('../../storage/file-lock.js');
  return {
    healthRoot: stateRoot,
    run: liveRun,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    log: opts.log ?? ((line) => process.stderr.write(`${line}\n`)),
    elsBin: installedBin('els'),
    handRelay: host => {
      const { liveRelayPinFacts } = require('../../llm/brain-relay/serve-facts.js') as typeof import('../../llm/brain-relay/serve-facts.js');
      return liveRelayPinFacts({ kind: 'hand-mission', host, onHq: false });
    },
    elsTarget: host => federation().newTarget(host) !== undefined,
    elnBin: installedBin('eln'),
    hqSsh: () => {
      if (opts.hq) return opts.hq;
      try { const { hqHosts } = require('../resource-facts/route.js') as typeof import('../resource-facts/route.js'); return hqHosts()[0] ?? ''; } catch { return ''; }
    },
    bodySeats: host => { const m = require('../../worker/body-seat.js') as typeof import('../../worker/body-seat.js'); return m.seatsOn(host); },
    gateDomain: () => { try { return (require('../remote-hand/index.js') as typeof import('../remote-hand/index.js')).liveGateDomain(); } catch { return undefined; } },
    hqSeatsRoot: () => join(dirname(stateRoot), 'seats'),
    registry: {
      rows: () => { const r = readSeatRegistry(registryFile); return r.status === 'ready' ? r.registry.seats : []; },
      bind: (seat, host, target, runtime, optIn) => { bindRemoteSeatRow(seat, host, target, { seatStateRoot: stateRoot }, { runtime, optIn }); },
      remove: (seat) => { removeSeatRegistryRows(new Set([seat]), { seatStateRoot: stateRoot }); },
    },
    federation: {
      read: () => { const p = fedFile(); return p && existsSync(p) ? readFileSync(p, 'utf8') : null; },
      write: (text) => {
        const p = fedFile(); if (!p) throw new Error('no federation.yaml');
        const unlock = acquireLockSync(`${p}.lock`, { breakDeadHolder: false, staleMs: 5 * 60_000 });
        try { const tmp = `${p}.tmp-${process.pid}`; writeFileSync(tmp, text); renameSync(tmp, p); } finally { unlock(); }
      },
      lint: async () => (await import('../../cli/federation-cli.js')).federationLintLive(undefined, true),
    },
    panes: async () => {
      const rows = await (await import('../../els/federation-client.js')).federationPaneRows();
      if (!rows) return null;
      return distinctPanes(rows.filter((p) => typeof p.seat === 'string' && typeof p.address === 'string' && p.state !== 'exited').map((p) => {
        const st = (p.status as { state?: unknown } | undefined)?.state;
        return { ...(p.driveHolder === true ? { driveHolder: true } : {}), ...(typeof p.pid === 'number' ? { pid: p.pid } : {}), address: String(p.address), host: String(p.host ?? ''), seat: String(p.seat).toUpperCase(), kind: String(p.kind ?? ''), working: st === 'WORKING' };
      }));
    },
    readScreen: async (address) => (await import('../../els/federation-client.js')).federationReadScreen(address),
    screenJudge: (jp) => {
      const { fileVerdictCache } = require('./screen-judge.js') as typeof import('./screen-judge.js');
      return {
        cache: fileVerdictCache(join(stateRoot, 'hand-spawn', 'screen-verdicts.json')),
        classify: async (system, user) => {
          const { roleLlm } = require('../../loop-agent/role-llm.js') as typeof import('../../loop-agent/role-llm.js');
          const llm = roleLlm(jp.llmRole, { maxTokens: jp.maxTokens, timeoutMs: jp.timeoutMs, site: 'hand-spawn:screen-judge' });
          return llm ? (await llm.complete(system, user)).text : null;
        },
      };
    },
    screenClass: (screen) => {
      try { const t = require('../tab-health/index.js') as typeof import('../tab-health/index.js'); return t.screenClass(screen, t.readScreenSignatures()); } catch { return null; }
    },
    workEvents: (sinceMs) => {
      const { readFacts } = require('../../fed-state/ledger.js') as typeof import('../../fed-state/ledger.js');
      const { HAND_WORK_FACTS, handWorkEvents } = require('../../fed-state/work-event.js') as typeof import('../../fed-state/work-event.js');
      const read = sinceMs === 0 ? readFacts({ only: HAND_WORK_FACTS }) : readFacts({ since: new Date(sinceMs) });
      if (sinceMs === 0 && read.skipped) throw new Error('Cannot determine open claim: work ledger contains unreadable rows');
      return handWorkEvents(read.facts);
    },
    paceById: () => { try { return (require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js')).livePaceById(); } catch { return {}; } },
    codexAccountOrder: () => { try { return (require('./index.js') as typeof import('./index.js')).loadCodexAccountOrder(); } catch { return []; } },
    releaseCell: async (seat, cell) => {
      try {
        const { runWorkReleaseWithReport, summarizeReleaseForHandStop } = await import('../hand-release/live.js');
        const { exitCode, report } = await runWorkReleaseWithReport(cell, { seat });
        return summarizeReleaseForHandStop(exitCode, report);
      } catch (e) { return `release failed: ${short(String(e), 80)}`; }
    },
  };
}

/** One live spawn with the kit's own wiring (policy · hands.yaml · HQ wrapper · hand folders) — the CLI and the GUARDIAN tick. */
export async function spawnLive(opts: SpawnOptions & { readonly hq?: string }, io?: { deps: SpawnDeps; hosts: ReturnType<typeof liveHosts> }): Promise<SpawnResult> {
  const k = await import('./index.js');
  const { remoteHandWrapper } = await import('../remote-hand/index.js');
  const { remoteEnsureCommand } = await import('../hand-workspace/index.js');
  const policy = k.loadHandSpawnPolicy();
  const hands = k.loadHandsModels();
  const deps = io?.deps ?? await liveSpawnDeps({ log: () => {}, ...(opts.hq ? { hq: opts.hq } : {}) });
  const hq = deps.hqSsh();
  if (!opts.dryRun && !hq) throw new Error('no HQ ssh name (resource registry) — pass --hq');
  const gate = deps.gateDomain();
  return placeSpawn(opts, policy, io?.hosts ?? liveHosts(), deps, (selected, limited) => spawnHand(selected, limited, hands, deps,
    (seat, platform) => remoteHandWrapper(hq, seat, deps.hqSeatsRoot(), { platform, ...(gate ? { gateDomain: gate } : {}) }),
    (seat, hqRoot) => remoteEnsureCommand(seat, hqRoot, 'remote')));
}

/** HEAVY-OFFLOAD: a hand opened ON the HQ gets the offload shim dir (heavy-offload.yaml paths.shim_dir) · any other host none. */
function hqOffloadShimDir(host: string, home: string, readers?: SpawnDeps['offload']): { dir?: string; note?: string } {
  try {
    const ho = require('../heavy-offload/index.js') as typeof import('../heavy-offload/index.js');
    const policy = readers ? readers.loadPolicy() : (require('../heavy-offload/live.js') as typeof import('../heavy-offload/live.js')).loadOffloadPolicy();
    const hosts = readers ? readers.hqHosts() : (require('../resource-facts/route.js') as typeof import('../resource-facts/route.js')).hqHosts();
    if (!policy.enabled || !ho.isHq(policy, { [policy.hq.roleEnv]: undefined }, host, hosts)) return {};
    return { dir: ho.expandHome(policy.paths.shimDir, home) };
  } catch {
    return { note: `offload policy load failed for ${host} (heavy-offload.yaml); check policy and retry` };
  }
}
