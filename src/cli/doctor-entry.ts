import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import windowsPolicy from '../../graphs/policies/desktop-win-native-fallback.yaml';
import type { DoctorCliDeps } from './doctor-cli.js';
import { writeStdoutJson } from './stdout-json.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** 저장소가 시험한 bun 판 — 패키지 뿌리의 `.bun-version`(설치기·Pod 이미지와 같은 한 칸). 못 읽으면 null. */
export function readBunPin(root: string, read: (path: string) => string = (path) => readFileSync(path, 'utf8')): string | null {
  try {
    const value = read(join(root, '.bun-version')).trim();
    return /^\d+\.\d+\.\d+$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** Shared help and catalog registration. Only the full entry attaches diagnostic actions. */
export function registerDoctorEntry(program: Command, deps: Pick<DoctorCliDeps, 'env' | 'out' | 'setExitCode' | 'platform' | 'arch' | 'repositoryRoot' | 'remedyDeps'> = {}) {
  const out = deps.out ?? { log: (value: string) => writeStdoutJson(`${value}\n`) };
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const doctor = program.command('doctor').helpCommand(false)
    .description('Reports whether credentials resolve and where each resolution comes from')
    .option('--json', 'structured output');
  const nodeModules = doctor.command('node-modules')
    .description('Check installed top-level packages against bun.lock (read-only)')
    .option('--dir <tree>', 'tree to check', process.cwd())
    .option('--all', 'also check nested package.json trees')
    .option('--json', 'structured output');
  // DOCTOR-REMEDY-CATALOG — the doctor's door to the signed remedy catalog (the same module the desktop first run uses).
  doctor.command('remedy')
    .description('Signed remedy catalog: each mirror\'s manifest (verified or why not), or fetch a symptom\'s part into the verified store')
    .option('--symptom <code>', 'fetch this symptom\'s part (e.g. FIRSTRUN_DEPS_MISSING)')
    .option('--package <tgz>', 'the CLI package the part must fit (its sha256 selects the part)')
    .option('--app-version <v>', 'the desktop app version (default: this Elanous release)')
    .option('--store <dir>', 'verified parts store (default: the desktop app\'s parts store on Windows, else <state root>/parts)')
    .option('--json', 'structured output')
    .action(async (opts: { symptom?: string; package?: string; appVersion?: string; store?: string; json?: boolean }, command: Command) => {
      const json = opts.json || command.parent?.opts().json === true;
      const remedy = await import('../../apps/desktop/src/doctor-remedy.js');
      // review r1 ④: the app ships with the same release as this CLI — a guessed 0.0.0 would hide parts gated by min_app_version
      const appVersion = opts.appVersion ?? (JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as { version: string }).version;
      const policy = deps.remedyDeps?.policy ?? remedy.repairPolicy();
      // the app's own store on Windows (policy store_dir under %LOCALAPPDATA%) · elsewhere under the isolated state root
      const store = opts.store ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, ...policy.storeDir.split('\\'))
        : join((await import('../autopilot/state-paths.js')).elanousStateRoot(), 'parts'));
      if (!opts.symptom) {
        const mirrors = [];
        for (const m of policy.mirrors) {
          try {
            const res = await (deps.remedyDeps?.fetchImpl ?? fetch)(m.base + policy.manifestName, { signal: AbortSignal.timeout(policy.manifestTimeoutMs) });
            if (!res.ok) { mirrors.push({ id: m.id, status: `http-${res.status}` }); continue; }
            const manifest = remedy.verifyManifest(await res.text(), policy.trustedKeys);
            mirrors.push({ id: m.id, status: 'verified', published_at: manifest.published_at, parts: manifest.parts.length });
          } catch (error) {
            mirrors.push({ id: m.id, status: error instanceof remedy.RepairError ? error.code : 'REPAIR_MANIFEST_UNREACHABLE' });
          }
        }
        const catalog = Object.entries(policy.catalog).map(([symptom, row]) => ({ symptom, title: row.title, remedies: row.remedies }));
        await out.log(json ? JSON.stringify({ mirrors, catalog, store }, null, 2)
          : [...mirrors.map((m) => `mirror ${m.id}: ${m.status}${'parts' in m ? ` · ${m.parts} parts · ${m.published_at}` : ''}`),
            ...catalog.map((c) => `${c.symptom}: ${c.remedies.join(' → ')}`)].join('\n'));
        if (!mirrors.some((m) => m.status === 'verified')) setExitCode(1);
        return;
      }
      const packageSha256 = opts.package ? await remedy.sha256File(resolve(opts.package)) : undefined;
      const lines: string[] = [];
      // The Windows Bun archive is keyed by the installer pin and architecture.
      const version = opts.symptom === 'BUN_RUNTIME_MISSING' && (deps.platform ?? process.platform) === 'win32'
        ? readBunPin(deps.repositoryRoot ?? repositoryRoot) : null;
      const match = version ? { version, arch: deps.arch ?? process.arch } : undefined;
      const found = await remedy.findPart({ symptom: opts.symptom, packageSha256, appVersion, match }, {
        store, policy, fetchImpl: deps.remedyDeps?.fetchImpl, onLine: (l) => lines.push(l),
      });
      await out.log(json ? JSON.stringify({ ...found, lines }, null, 2) : [...lines, found.ok ? `ok: ${found.path}` : remedy.repairMissLine(found, policy)].join('\n'));
      if (!found.ok) setExitCode(1);
    });
  const network = doctor.command('network')
    .description('Network preflight: updates, doctor-remedy mirrors, Codex trial relay, ChatGPT/OpenAI, npm, GitHub — pass/blocked/slow, alternatives and an IT allow-list request (nothing is sent)')
    .option('--json', 'structured output')
    .option('--save <dir>', 'also write network-preflight.json and network-preflight.txt (Korean summary) into this folder');
  // PREGATE-RUNTIME-DRIFT-P0: the running pregate (hand copy under ~/elanous-hq) vs main — exit 1 drift/missing · 2 unmeasured.
  const pregateRuntime = doctor.command('pregate-runtime')
    .description('Pregate runtime drift: each runtime tools file (pregate.py · promise-check.py) sha256 vs the same path on main — drift · runtime-missing · unmeasured (an unread main is never ok)')
    .option('--runtime-dir <dir>', 'the running tools folder (default ${hq.root}/seat-state/RES/tools)')
    .option('--repo <dir>', 'git repo holding main (default ${hq.root}/repo.git)')
    .option('--ref <ref>', 'compare against this ref (default: origin main tip by ls-remote · fetched when absent)')
    .option('--file <name...>', 'tools files to compare (add promise-check.py once it is on main · #47238)', ['pregate.py'])
    .option('--json', 'structured output');
  const hostCheck = doctor.command('host')
    .description('Check fleet host readiness (membership needs a repository checkout and a named remote worker)')
    .argument('<host>', "SSH name in fleet intent; an unknown name fails membership; 'local' checks readiness without membership")
    .option('--role <role>', 'host role: worker or hq', 'worker')
    .option('--fix', 'attempt policy-controlled repair of a broken tailnet route')
    .option('--json', 'structured output');
  const autoLongRun = doctor.command('auto-long-run')
    .description('Record one automatic doctor visit when a running Pod crosses 60 minutes')
    .argument('<runId>', 'run id whose ledger receives the visit')
    .requiredOption('--started-at <iso>', 'Pod status.startTime as an ISO timestamp')
    .option('--json', 'structured output');
  const visitCommand = doctor.command('visit')
    .description('Record a doctor visit (triage symptom) in the run ledger of that run')
    .argument('<runId>', 'run id whose ledger receives the visit')
    .option('--json', 'structured output');
  const reviewBrief = doctor.command('review-brief')
    .description('Build a review-round card from saved reviews for the current PR head')
    .requiredOption('--pr <number>', 'PR number')
    .option('--json', 'structured output');
  const statusCommand = doctor.command('status')
    .description('Summarize recorded doctor visits by symptom with recent visit lines')
    .option('--run <runId>', 'limit the summary to one run ledger')
    .option('--json', 'structured output');
  const env = deps.env ?? process.env;
  const tag = env.ELANOUS_LANG ?? env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale;
  const locale = tag.trim().toLowerCase().split(/[-_]/u, 1)[0] === 'ko' ? 'ko' : 'en';
  const words = windowsPolicy.windows.upgrade[locale];
  doctor.option('--wsl', words.enable).option('--native', words.back).option('--continue-native', words.continue_native);
  doctor
    .option('--credentials', 'show per-credential details in human-readable output')
    .option('--bundle', 'write a redacted diagnostics archive for support')
    .option('--upload', 'send the bundle to diagnostics.uploadUrl after consent (requires --bundle)')
    .option('--out <dir>', 'output directory for --bundle')
    .option('--fix', 'show repairs; git installation asks on a TTY (other repairs require --yes)')
    .option('--add <tool>')
    .option('--user-path <dir>', 'Windows: add one directory to the user PATH (HKCU\\Environment · value kind kept · add only · WM_SETTINGCHANGE)')
    .option('--setup-tools', 'also repair missing installer prerequisites (requires --fix --yes)')
    .option('--advise', 'ask the configured LLM to rank catalog repairs (read-only advice)')
    .option('--yes', 'apply planned doctor repairs (--fix), or confirm bundle upload (--bundle --upload)')
    .option('--sudo', 'also run the planned sudo install lines — only where `sudo -n true` works (requires --fix --yes)')
    .option('--restart', 'restart the nexus service when it runs a different version than this installed copy, then verify it (requires --fix --yes · interrupts bots, terminals and running turns)')
    .option('--onboarding', 'can this machine use its AI tools now? env ⊕ one row per tool on this side (Windows native · WSL · macOS · Linux) — installed · version · signed in · fix · person step (graphs/policies/onboarding-tools.yaml) · with --fix --yes runs the fix lines')
    .option('--classroom', 'same as --onboarding')
    .option('--events', 'with --onboarding: print progress as JSON lines (step · approval waiting/approved/declined · restart) for the setup screens')
    .option('--upgrade', 'after an update: carry out only the doctor contract items that are new or moved since this installation last passed (graphs/policies/doctor-contract.yaml · user scope only · never asks for administrator)');
  return { doctor, locale, words, nodeModules, network, pregateRuntime, hostCheck, autoLongRun, visitCommand, reviewBrief, statusCommand } as const;
}
