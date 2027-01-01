// Local-only startup diagnostics. Never sends error details off the device.
import type { OnboardingEnvRow, OnboardingReport, OnboardingSide, OnboardingStatus, OnboardingToolRow } from '../../../src/cli/doctor-onboarding.js';

export type DoctorRun = (args: readonly string[]) => Promise<{ code: number | null; stdout: string }>;

export interface OnboardingDoctorRow {
  id: string;
  side: OnboardingSide;
  kind: 'env' | 'tool';
  label: string;
  status: OnboardingStatus;
  passed: boolean;
  value: string;
  fix?: string;
  human?: string;
  canFix: boolean;
  expanded: boolean;
  optional?: boolean;
}

export interface OnboardingDoctorTable {
  rows: OnboardingDoctorRow[];
  nativeAvailable: boolean;
  wslAvailable: boolean;
  allPassed: boolean;
  todo: number;
}

/** Only the explicit repair choice can pass --yes; bundle/upload/advice are never invoked. */
export async function runLocalDoctor(run: DoctorRun, repair = false): Promise<string> {
  try {
    const result = await run(repair ? ['doctor', '--fix', '--yes', '--json'] : ['doctor', '--json']);
    const output = result.stdout.trim().slice(0, 12000);
    return `Exit: ${result.code ?? 'unavailable'}\n${output || 'Local doctor did not return a report.'}`;
  } catch (error) {
    return `Local doctor unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

const LATER_STATUS = 'Some optional parts of Elanous are still being set up. You can finish them later with Fix it.';

export function firstRunDoctorVerdict(code: number | null, stdout: string): 'healthy' | 'blocking' | 'later' {
  if (code === null) return 'later';
  try {
    const json = JSON.parse(stdout) as RepairJson | null;
    const report = json?.report ?? json;
    if (code === 0 && report?.ok === true) return 'healthy';
    if (Array.isArray(report?.requiredMissing) && report.requiredMissing.length) return 'blocking';
  } catch { /* The CLI may still be starting. */ }
  return 'later';
}

/** Run once on a new profile, and again whenever a startup component fails. */
export async function runStartupDoctor(
  firstRun: boolean,
  detail: string,
  run: DoctorRun,
  markAttempted: () => void,
  showLaterStatus?: (line: string) => void,
): Promise<string | null> {
  if (!firstRun && !detail) return null;
  let resultForNotice: Awaited<ReturnType<DoctorRun>> = { code: null, stdout: '' };
  const report = await runLocalDoctor(async (args) => {
    const result = await run(args);
    // A missing CLI / failed spawn must not permanently suppress the first-run check.
    if (firstRun && result.code !== null) {
      try { markAttempted(); } catch { /* retry on next launch if the marker cannot be saved */ }
    }
    resultForNotice = result;
    return result;
  });
  if (detail) return report;
  // Use the full JSON before the technical sheet's 12,000-character display limit.
  const { code, stdout } = resultForNotice;
  const verdict = firstRunDoctorVerdict(code, stdout);
  if (verdict === 'later') showLaterStatus?.(LATER_STATUS);
  return verdict === 'blocking' ? `Exit: ${code}\n${stdout.trim()}` : null;
}

interface StartupDoctorWarning {
  type: 'warning';
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}

export interface StartupDaemonRepair {
  wake: () => Promise<string>;
  showResult: (detail: string) => Promise<void>;
}

export interface StartupQuarantineRepair {
  remove: () => Promise<string>;
  showResult: (detail: string) => Promise<void>;
}

async function applyStartupRepair(
  run: DoctorRun,
  isClosed: () => boolean,
  failPrefix: string,
  repair: () => Promise<string>,
  showResult: (detail: string) => Promise<void>,
): Promise<void> {
  if (isClosed()) return;
  let result: string;
  try {
    result = await repair();
  } catch (error) {
    result = `${failPrefix}: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (isClosed()) return;
  const refreshed = await runLocalDoctor(run);
  if (!isClosed()) await showResult(`${result}\n\nLocal doctor:\n${refreshed}`);
}

const FIX_LABEL = 'Fix it';
const DETAILS_LABEL = 'Show details';
const NOT_NOW_LABEL = 'Not now';
const COPY_LABEL = 'Copy diagnostics';

/** The words a person reads. Built from fixed sentences only: component causes, paths, environment variable names and
 *  service-manager terms stay behind «Show details» (DESKTOP-FIRST-RUN-NO-SCARY-MODAL). */
export function humanStartupNotice(detail: string, report?: string): { message: string; detail: string } {
  const lines = new Set<string>();
  for (const line of detail.split('\n')) {
    const area = line.split(':')[0]?.trim().toLowerCase() ?? '';
    if (!area) continue;
    if (area.startsWith('daemon')) lines.add('Elanous could not start its background service.');
    else if (area.startsWith('quarantine')) lines.add('macOS is blocking part of Elanous.');
    else lines.add('Part of the Elanous window did not load.');
  }
  if (!lines.size && report) {
    for (const line of humanRepairItems(report).now) lines.add(line);
  }
  if (!lines.size) lines.add('The local check found something that needs fixing.');
  return {
    message: 'Elanous is not fully working',
    detail: `${[...lines].join('\n')}\n\nChoose Fix it and Elanous repairs this by itself. Nothing is uploaded.`,
  };
}

/** One repair finding in plain words (DESKTOP-FIXIT-DEV-JSON-EXPOSED · OP review m2): what is wrong · what that turns off · what to do
 *  next — never a path, command or reason text. `later` = optional: the rest of Elanous works without it (shown apart, «can wait»). */
type RepairWords = { what: string; impact: string; next: string; later?: true };
const RETRY = 'restart Elanous and choose Fix it again';
const LATER = 'you can do this later with Fix it';
const REPAIR_STEP_WORDS: Record<string, RepairWords> = {
  'private-files': { what: 'Elanous could not make its own files private', impact: 'other accounts on this computer may be able to read them', next: RETRY },
  'install-path': { what: 'Elanous could not add itself to your command path', impact: 'the elanous command does not work in a terminal', next: `${RETRY}` },
  'key-cache-permissions': { what: 'Elanous could not protect its saved keys', impact: 'other accounts on this computer may be able to read them', next: RETRY },
  'bun-tmpdir': { what: 'Elanous could not prepare its temporary folder', impact: 'building apps may fail', next: RETRY },
  'service-file': { what: 'Elanous could not set up its background service', impact: 'Elanous stops working when you close its window', next: RETRY },
  'service-secrets': { what: 'Elanous could not set up its background service', impact: 'Elanous stops working when you close its window', next: RETRY },
  'node-pty-rebuild': { what: 'Elanous could not rebuild its terminal part', impact: 'the terminal pane does not open', next: RETRY },
  'win-node': { what: 'Elanous could not update Node.js', impact: 'some of its tools do not start', next: RETRY },
  'python-env': { what: 'Elanous could not set up its Python tools', impact: 'only the Python-based tools are off', next: LATER, later: true },
  'python-managed': { what: 'Elanous could not set up its Python tools', impact: 'only the Python-based tools are off', next: LATER, later: true },
  'static-tools': { what: 'Elanous could not install some of its helper tools', impact: 'a few extra commands are missing', next: LATER, later: true },
  rg: { what: 'Elanous could not install its search tool', impact: 'searching your files is slower', next: LATER, later: true },
};
const UNKNOWN_STEP: RepairWords = { what: 'One repair step did not finish', impact: 'part of Elanous may not work', next: RETRY };
/** Required tools that Fix it installs by itself (doctor --fix installs git) — the next action says so. */
const SELF_INSTALLED: Record<string, RepairWords> = {
  git: { what: 'Git is not installed', impact: 'code repository features are turned off', next: 'choose Fix it again and Elanous installs it automatically' },
};
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;
const MAX_REPAIR_LINES = 6;
const sentence = (w: RepairWords) => `${w.what} · ${w.impact} · ${w.next.charAt(0).toUpperCase()}${w.next.slice(1)}.`;

type RepairJson = {
  ok?: unknown; reason?: unknown; requiredMissing?: unknown; externalCommands?: unknown;
  report?: { ok?: unknown; reason?: unknown; requiredMissing?: unknown; externalCommands?: unknown };
  results?: { items?: { id?: unknown; result?: unknown }[] };
  ran?: { code?: unknown }[];
};

function parseRepair(repaired: string): { exit: string | null; json: RepairJson | null } {
  const exit = /^Exit: (\S+)\n/.exec(repaired)?.[1] ?? null;
  if (exit === null) return { exit, json: null };
  try {
    const json = JSON.parse(repaired.slice(repaired.indexOf('\n') + 1)) as unknown;
    return { exit, json: json && typeof json === 'object' ? json as RepairJson : null };
  } catch {
    return { exit, json: null };
  }
}

/** What a person reads after «Fix it», split in two: `now` must be fixed for Elanous to work · `later` is optional (the rest works).
 *  Every line = what · what it turns off · the next action. Fixed sentences only; tool names only when plain short names; at most six
 *  lines in all, the required ones first. */
export function humanRepairItems(repaired: string): { now: string[]; later: string[] } {
  const { exit, json } = parseRepair(repaired);
  if (exit === null) return { now: [sentence({ what: 'Elanous could not run its local check', impact: 'it cannot tell what is wrong', next: RETRY })], later: [] };
  if (!json) return { now: [sentence({ what: 'The local check did not return a readable result', impact: 'Elanous cannot tell what is wrong', next: RETRY })], later: [] };
  const now = new Set<string>(); const later = new Set<string>();
  const add = (w: RepairWords) => (w.later ? later : now).add(sentence(w));
  const report = json.report ?? json;
  if (report.reason !== undefined && report.ok !== true) add({ what: 'The local check could not finish', impact: 'Elanous cannot tell what is wrong', next: RETRY });
  const missing = Array.isArray(report.requiredMissing) ? report.requiredMissing : [];
  for (const name of missing) {
    const plain = typeof name === 'string' && TOOL_NAME.test(name) ? name : null;
    add(plain && SELF_INSTALLED[plain] ? SELF_INSTALLED[plain]!
      : { what: plain ? `${plain} is not installed` : 'A tool Elanous needs is not installed', impact: 'Elanous cannot start the parts that need it', next: plain ? `${RETRY}; if it stays, install ${plain} yourself` : RETRY });
  }
  // optional tools (any tier but required) that are missing or broken: the rest of Elanous works — «can wait»
  for (const c of Array.isArray(report.externalCommands) ? report.externalCommands as { name?: unknown; tier?: unknown; status?: unknown }[] : []) {
    if (!c || c.tier === 'required' || (c.status !== 'missing' && c.status !== 'broken')) continue;
    const plain = typeof c.name === 'string' && TOOL_NAME.test(c.name) ? c.name : null;
    add({ what: plain ? `${plain} is not installed` : 'An optional tool is not installed', impact: 'only the features that use it are off', next: LATER, later: true });
  }
  for (const item of json.results?.items ?? []) {
    if (item?.result !== 'failed') continue;
    add((typeof item.id === 'string' && REPAIR_STEP_WORDS[item.id]) || UNKNOWN_STEP);
  }
  for (const step of Array.isArray(json.ran) ? json.ran : []) {
    if (step?.code !== 0) add({ what: 'One setup step did not finish', impact: 'part of Elanous may not work', next: RETRY });
  }
  if (!now.size && !later.size) add({ what: 'The local check still reports a problem', impact: 'part of Elanous may not work', next: RETRY });
  // six lines in all: the required ones first; one line kept for the optional ones when there are any
  const fit = (list: string[], room: number, more: (k: number) => string) => (list.length <= room ? list : [...list.slice(0, room - 1), more(list.length - room + 1)]);
  const nowShown = fit([...now], MAX_REPAIR_LINES - (later.size ? 1 : 0), (k) => `${k} more problems.`);
  const laterShown = fit([...later], MAX_REPAIR_LINES - nowShown.length, (k) => `${k} more optional items.`);
  return { now: nowShown, later: laterShown };
}

/** The same list, flat — required first. */
export function humanRepairLines(repaired: string): string[] {
  const { now, later } = humanRepairItems(repaired);
  return [...now, ...later];
}

/** «Needs fixing» (required) apart from «Can wait» (optional) — a person sees what blocks Elanous first. */
function repairSections(repaired: string): string {
  const { now, later } = humanRepairItems(repaired);
  const block = (title: string, lines: string[]) => (lines.length ? `${title}\n${lines.map((line) => `• ${line}`).join('\n')}` : '');
  return [block('Needs fixing:', now), block('Can wait (optional — the rest of Elanous works):', later)].filter(Boolean).join('\n\n');
}

/** The repair outcome in plain words; the raw doctor output is never shown — only copied on «Copy diagnostics».
 *  `doctor --fix --json` nests the verdict under `report` (the plain check keeps it at the top). */
export function humanRepairResult(repaired: string, canCopy = true): { ok: boolean; message: string; detail: string } {
  const { exit, json } = parseRepair(repaired);
  const ok = exit === '0' && json !== null && (json.report ? json.report.ok === true : json.ok === true);
  return ok
    ? { ok, message: 'Elanous is fixed', detail: 'Everything checks out now.' }
    : {
      ok,
      message: 'Some problems are still there',
      detail: `${repairSections(repaired)}\n\nRestart Elanous. If it still does not work, ${canCopy ? `choose ${COPY_LABEL} and paste them into your message to support` : 'contact support'}.`,
    };
}

/** Plain-words sheet with one next action; the technical sheet (every repair button and the raw report) only on «Show details».
 *  `setupActive` — the first-run setup is on screen: installing and starting the components is its job, so no sheet at all. */
export async function showStartupDoctorWarning(
  firstRun: boolean,
  detail: string,
  run: DoctorRun,
  markAttempted: () => void,
  showSheet: (options: StartupDoctorWarning) => Promise<{ response: number }>,
  isClosed: () => boolean,
  daemonRepair?: StartupDaemonRepair,
  quarantineRepair?: StartupQuarantineRepair,
  setupActive: () => boolean = () => false,
  showLaterStatus?: (line: string) => void,
): Promise<{ response: number } | undefined> {
  if (setupActive()) {
    if (firstRun && !detail) showLaterStatus?.(LATER_STATUS);
    if (detail) console.log(`[desktop] startup check deferred to first-run setup: ${detail.replace(/\n/g, ' · ')}`);
    return;
  }
  const report = await runStartupDoctor(firstRun, detail, run, markAttempted, showLaterStatus);
  if (report === null || isClosed()) return;
  if (setupActive()) {
    if (firstRun && !detail) showLaterStatus?.(LATER_STATUS);
    return;
  }
  console.log(`[desktop] startup check needs attention: ${detail.replace(/\n/g, ' · ') || 'local doctor'}`);
  const notice = humanStartupNotice(detail, report);
  const front = await showSheet({
    type: 'warning', title: 'Elanous', message: notice.message, detail: notice.detail,
    buttons: [FIX_LABEL, DETAILS_LABEL, NOT_NOW_LABEL], defaultId: 0, cancelId: 2,
  });
  if (isClosed()) return;
  // main.ts reads 0 = repair all · 1 = retry checks · anything else = nothing.
  if (front.response === 0) return { response: 0 };
  if (front.response !== 1) return { response: 2 };
  const wakeLabel = 'Wake daemon';
  const quarantineLabel = 'Remove quarantine';
  const buttons = [
    'Repair all',
    'Retry checks',
    ...(daemonRepair ? [wakeLabel] : []),
    ...(quarantineRepair ? [quarantineLabel] : []),
    'Continue',
  ];
  const continueIndex = buttons.indexOf('Continue');
  const choice = await showSheet({
    type: 'warning', title: 'Elanous diagnostics',
    message: detail ? 'Some desktop components could not start' : 'Local check needs attention',
    detail: `${detail ? `${detail}\n\n` : ''}Local doctor:\n${report.slice(0, 12000 + report.indexOf('\n') + 1)}\n\nNo diagnostic report is uploaded. Repair applies the doctor's planned repairs; panel failures may require restarting Elanous.`,
    buttons, defaultId: continueIndex, cancelId: continueIndex,
  });
  const selected = buttons[choice.response];
  if (daemonRepair && selected === wakeLabel) {
    await applyStartupRepair(run, isClosed, 'Daemon wake failed', daemonRepair.wake, daemonRepair.showResult);
    return;
  }
  if (quarantineRepair && selected === quarantineLabel) {
    await applyStartupRepair(run, isClosed, 'Quarantine removal failed', quarantineRepair.remove, quarantineRepair.showResult);
    return;
  }
  if (selected === 'Repair all') return { response: 0 };
  if (selected === 'Retry checks') return { response: 1 };
  return { response: 2 };
}

/** After «Fix it»: plain words first. The doctor output stays folded — «Copy diagnostics» puts it on the clipboard for support,
 *  it is never laid out on screen (DESKTOP-FIXIT-DEV-JSON-EXPOSED). Without a clipboard the sheet offers only OK. */
export async function showRepairResult(
  repaired: string,
  showSheet: (options: { type: 'info' | 'warning'; title: string; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number }) => Promise<{ response: number }>,
  isClosed: () => boolean,
  copyDiagnostics?: (text: string) => void,
): Promise<void> {
  const { ok, message, detail } = humanRepairResult(repaired, copyDiagnostics !== undefined);
  const canCopy = !ok && copyDiagnostics !== undefined;
  const choice = await showSheet({
    type: ok ? 'info' : 'warning', title: 'Elanous', message, detail,
    buttons: canCopy ? ['OK', COPY_LABEL] : ['OK'], defaultId: 0, cancelId: 0,
  });
  if (!canCopy || choice.response !== 1 || isClosed()) return;
  let copied = true;
  try { copyDiagnostics(`Elanous repair diagnostics\n${repaired}`); } catch { copied = false; }
  if (isClosed()) return;
  await showSheet({
    type: copied ? 'info' : 'warning', title: 'Elanous',
    message: copied ? 'Diagnostics copied' : 'Could not copy the diagnostics',
    detail: copied ? 'Paste them into your message to support. Nothing was uploaded.' : 'Restart Elanous and try Fix it again.',
    buttons: ['OK'], defaultId: 0, cancelId: 0,
  });
}

export class StartupDiagnostics {
  private issues = new Map<string, string>();

  capture(area: string, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    this.issues.set(area, detail);
  }

  run(area: string, action: () => void): boolean {
    try {
      action();
      this.issues.delete(area);
      return true;
    } catch (error) {
      this.capture(area, error);
      return false;
    }
  }

  issue(area: string): string | undefined {
    return this.issues.get(area);
  }

  clear(area: string): void {
    this.issues.delete(area);
  }

  describe(): string {
    return [...this.issues].map(([area, detail]) => `${area}: ${detail}`).join('\n');
  }
}

/** Run optional feature-ready hooks without letting one block desktop startup. */
export function runFeatureStartupHooks(
  diagnostics: StartupDiagnostics,
  hooks: readonly (() => void)[],
  afterHooks?: () => void,
): void {
  hooks.forEach((hook, index) => diagnostics.run(`Feature startup hook ${index + 1}`, hook));
  afterHooks?.();
}

const ENV_LABELS: Readonly<Record<string, string>> = {
  os: 'Windows',
  'windows-update': 'Windows Update',
  python: 'Python',
  wsl: 'WSL',
  'pwsh-runtime': 'PowerShell runtime',
  winget: 'App Installer (winget)',
  path: 'PATH',
  proxy: 'Proxy',
  'class-session': 'Class session',
};

function isOnboardingPassed(status: OnboardingStatus): boolean {
  return status === 'ok' || status === 'info';
}

/** Parse `eln doctor --onboarding --json` stdout safely. Broken JSON or missing arrays never count as a valid report. */
export function parseOnboardingDoctorJson(stdout: string, expectedSide?: OnboardingSide): OnboardingReport | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  let doc: unknown;
  try { doc = JSON.parse(trimmed); } catch { return null; }
  if (!doc || typeof doc !== 'object') return null;
  const r = doc as Partial<OnboardingReport>;
  if ((r.side !== 'native' && r.side !== 'wsl') || !Array.isArray(r.env) || !Array.isArray(r.tools)) return null;
  if (expectedSide && r.side !== expectedSide) return null;
  return r as OnboardingReport;
}

/** Run `eln doctor --onboarding --json` on one side (native or WSL). Never throws; unavailable returns null. */
export async function runOnboardingDoctor(run: DoctorRun, side: OnboardingSide): Promise<OnboardingReport | null> {
  try {
    const result = await run(['doctor', '--onboarding', '--json']);
    if (result.code === null) return null;
    return parseOnboardingDoctorJson(result.stdout, side);
  } catch {
    return null;
  }
}

/** Run `eln doctor --onboarding --fix --yes --json` on one side and return the updated report. */
export async function fixOnboardingDoctorReport(run: DoctorRun, side: OnboardingSide): Promise<{ ok: boolean; report: OnboardingReport | null }> {
  try {
    const result = await run(['doctor', '--onboarding', '--fix', '--yes', '--json']);
    const report = result.code !== null ? parseOnboardingDoctorJson(result.stdout, side) : null;
    return { ok: result.code === 0 && report !== null, report };
  } catch {
    return { ok: false, report: null };
  }
}

/** Elanous runs without each of these: one AI is enough and has its own step, and winget only helps to install other programs. The
 *  terminal's `eln doctor` still counts them; on this page they are a choice. */
const CHOICE_ROWS: ReadonlySet<string> = new Set(['codex-cli', 'codex-desktop', 'claude-code', 'antigravity-cli', 'antigravity-app', 'winget']);

function toEnvRow(row: OnboardingEnvRow, side: OnboardingSide): OnboardingDoctorRow {
  const passed = isOnboardingPassed(row.status);
  return {
    id: `${side}:${row.id}`,
    side,
    kind: 'env',
    label: ENV_LABELS[row.id] ?? row.id,
    status: row.status,
    passed,
    value: row.value,
    ...(!passed && row.fix ? { fix: row.fix } : {}),
    ...(!passed && row.human ? { human: row.human } : {}),
    canFix: !passed && !CHOICE_ROWS.has(row.id) && Boolean(row.fix),
    expanded: !passed && !CHOICE_ROWS.has(row.id),
    ...(CHOICE_ROWS.has(row.id) ? { optional: true } : {}),
  };
}

function toToolRow(row: OnboardingToolRow, side: OnboardingSide): OnboardingDoctorRow {
  const passed = isOnboardingPassed(row.status);
  const human = !passed ? (row.human ?? row.notes?.[0]) : undefined;
  const optional = row.optional === true || CHOICE_ROWS.has(row.tool);
  return {
    id: `${side}:${row.tool}`,
    side,
    kind: 'tool',
    label: row.label || row.tool,
    status: row.status,
    passed,
    value: row.version ? `${row.version}${row.signedIn === false ? ' · sign in needed' : ''}` : (row.installed ? 'installed' : 'not installed'),
    ...(!passed && row.fix ? { fix: row.fix } : {}),
    ...(human ? { human } : {}),
    // A tool the check itself calls optional is a choice of the person: a quiet line, never a fault with a repair button.
    canFix: !passed && !optional && Boolean(row.fix),
    expanded: !passed && !optional,
    ...(optional ? { optional: true } : {}),
  };
}

/** Combine native and WSL onboarding doctor reports into a progress table.
 *  Only failed (✗) rows expand and offer a Fix button or one-line human step.
 *  WSL is optional: without it, it stays a quiet line that says where to switch it on. It is a fault only when the
 *  native check itself reports one (WSL was asked for). Before that check can answer, nothing is said about WSL. */
export function buildOnboardingDoctorTable(
  native: OnboardingReport | null,
  wsl: OnboardingReport | null,
  opts: { wslAvailable?: boolean } = {},
): OnboardingDoctorTable {
  const rows: OnboardingDoctorRow[] = [];
  if (native) {
    for (const e of native.env) {
      if (e.id === 'native-ready') continue;
      rows.push(toEnvRow(e, 'native'));
    }
    for (const t of native.tools) rows.push(toToolRow(t, 'native'));
  }

  const wslAvailable = opts.wslAvailable ?? (wsl !== null);
  if (wsl) {
    for (const e of wsl.env) {
      if (e.id === 'native-ready') continue;
      rows.push(toEnvRow(e, 'wsl'));
    }
    for (const t of wsl.tools) rows.push(toToolRow(t, 'wsl'));
  } else if (native) {
    const idx = rows.findIndex((r) => r.id === 'native:wsl');
    const existing = idx >= 0 ? rows[idx] : undefined;
    // `ok` = WSL is there and only its own check did not answer; a failed row = the person asked for WSL. Both stay as reported.
    if (!existing || existing.status === 'info') {
      const choice: OnboardingDoctorRow = {
        id: 'native:wsl', side: 'native', kind: 'env', label: 'WSL', status: 'info', passed: false, optional: true,
        value: existing?.value || 'WSL is optional', canFix: false, expanded: false,
      };
      if (idx >= 0) rows[idx] = choice;
      else rows.push(choice);
    }
  }

  const todo = rows.filter((r) => !r.passed && !r.optional).length;
  const nativeAvailable = native !== null;
  const allPassed = nativeAvailable && rows.length > 0 && rows.every((r) => r.passed || Boolean(r.optional));
  return { rows, nativeAvailable, wslAvailable, allPassed, todo };
}
