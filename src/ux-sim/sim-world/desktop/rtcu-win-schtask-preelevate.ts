// RTCU-WIN-SCHTASK-PREELEVATE (0.4.18 · landed #46952) — an allowlisted Windows admin task is registered in Task Scheduler
// with ONE UAC approval, then runs by name with ZERO UAC prompts; tampering is rejected. Cell SCENE-AUTHOR-3EF91EACD6A23A5B7CFE69FA.
// Real parts: the real entry points launchAdminKit (first-run-win.ts) · windowsDoctorRows (health-doctor.ts) · runAdminTask
// (win-schtask-elevate.ts) · decideWinTarget (os-permissions-win.ts). Fake parts: the schtasks boundary (a stateful
// SchedulerProcess that writes a ledger row per call) and the UAC prompt (a ledger row when the launch route asks for one).
// C1 first approval → exactly 1 UAC, the kit registers the task · second run → 0 UAC, the task runs by name ·
// E1 changed signature → run blocked + doctor row `fingerprint-mismatch` · deleted task → doctor row `absent` + UAC re-registration
//    offer · unknown task name / injected argument / inherited name → `denied`, schtasks never touched · UAC declined → only the
//    admin-window input is refused (normal windows still allowed) · registered action is fixed (no caller text in the command).
// U1 the ledger rows come out in the literal order below. Mutations — the signature comparison removed, or the allowlist removed,
//    in a bundle of the real module → the same events go RED.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchAdminKit, windowsKitArgs } from '../../../../apps/desktop/src/first-run-win.js';
import { windowsDoctorRows } from '../../../../apps/desktop/src/health-doctor.js';
import { decideWinTarget, winPermissionRows } from '../../../../apps/desktop/src/os-permissions-win.js';
import { runAdminTask, type SchedulerProcess } from '../../../../apps/desktop/src/win-schtask-elevate.js';
import type { SimWorldScenario } from '../types.js';

const ELEVATE_SRC = fileURLToPath(new URL('../../../../apps/desktop/src/win-schtask-elevate.ts', import.meta.url));
const FIRST_RUN_SRC = fileURLToPath(new URL('../../../../apps/desktop/src/first-run-win.ts', import.meta.url));
const DOCTOR_SRC = fileURLToPath(new URL('../../../../apps/desktop/src/health-doctor.ts', import.meta.url));
const KIT_SRC = new URL('../../../../scripts/windows-setup.ps1', import.meta.url);

interface Api {
  launchAdminKit: typeof launchAdminKit;
  windowsDoctorRows: typeof windowsDoctorRows;
  runAdminTask: typeof runAdminTask;
}
type Ledger = Array<{ op: 'inspect' | 'run' | 'uac-prompt' | 'register'; uac: boolean }>;
type Record = (kind: string, data: Readonly<globalThis.Record<string, unknown>>) => void;

/** The mutations: each removes one guard from the real win-schtask-elevate.ts text and must make the events above RED. */
const MUTATIONS = {
  'signature-check-removed':
    "if (!action.fingerprint || !verifiedFingerprint || action.fingerprint !== verifiedFingerprint) return 'signer-mismatch';",
  'allowlist-removed': "if (!Object.hasOwn(policy, name) || args.length) return 'denied';",
} as const;

/** The synthetic events through the real entry points. Returns null when every done-when line holds, else the first diff. */
async function exercise(api: Api, kitHash: string, record: Record): Promise<string | null> {
  const ledger: Ledger = [];
  let task = 'absent'; // what the fake Task Scheduler holds: 'absent' or the registered kit fingerprint
  const scheduler: SchedulerProcess = async (mode, name) => {
    ledger.push({ op: mode, uac: false });
    if (task === 'absent') return 'absent';
    if (mode === 'inspect') return task;
    return name === 'ElanousWindowsSetup' ? 'completed' : 'failed';
  };
  const mark = () => ledger.length;
  const ops = (from: number) => ledger.slice(from).map(row => row.op);
  const uacCount = () => ledger.filter(row => row.uac).length;
  // The fake UAC boundary: the launch route asked for an administrator prompt; approving runs the kit, which registers the task.
  const uacPrompt = (result: Awaited<ReturnType<typeof launchAdminKit>>, approve: boolean) => {
    if (result.route !== 'uac') return;
    ledger.push({ op: 'uac-prompt', uac: true });
    if (approve) { ledger.push({ op: 'register', uac: false }); task = kitHash; }
  };
  const fail = (what: string, observed: unknown) => `${what}: ${JSON.stringify(observed)}`;

  // 1 · first approval: no task → doctor row absent → the launch asks UAC once → the kit registers the task.
  let from = mark();
  const row1 = await api.windowsDoctorRows(scheduler);
  const first = await api.launchAdminKit('windows-setup.ps1', scheduler);
  uacPrompt(first, true);
  record('desktop.schtask.register', { rows: row1, route: first.route, uac: uacCount(), ledger: ops(from) });
  if (JSON.stringify(row1) !== '[{"kind":"scheduled-task","status":"absent"}]') return fail('doctor row before registration', row1);
  if (first.route !== 'uac') return fail('first approval route', first.route);
  if (uacCount() !== 1 || task !== kitHash) return fail('one-UAC registration', { uac: uacCount(), task });
  if (JSON.stringify(ops(from)) !== '["inspect","inspect","uac-prompt","register"]') return fail('registration ledger', ops(from));
  // The registered action is fixed: the elevated command carries only the kit path, nothing from the caller.
  const inner = (first.command[1][3] ?? '');
  if (first.command[0] !== 'powershell.exe' || !inner.includes('-Verb RunAs') ||
      !inner.includes(`-ArgumentList '-NoProfile -ExecutionPolicy Bypass -NonInteractive -File "windows-setup.ps1"'`)) {
    return fail('fixed elevated command', first.command);
  }

  // 2 · second launch: the task runs by name, no UAC.
  from = mark();
  const registered = await api.windowsDoctorRows(scheduler);
  record('desktop.schtask.registered', { rows: registered, ledger: ops(from) });
  if (JSON.stringify(registered) !== '[{"kind":"scheduled-task","status":"registered"}]' ||
      JSON.stringify(ops(from)) !== '["inspect"]') return fail('registered doctor row', registered);
  from = mark();
  const second = await api.launchAdminKit('windows-setup.ps1', scheduler);
  record('desktop.schtask.run', { route: second.route, uac: uacCount(), ledger: ops(from) });
  if (second.route !== 'scheduled-task' || (second.route === 'scheduled-task' && second.code !== 0)) return fail('second run route', second);
  if (uacCount() !== 1) return fail('zero-UAC subsequent run', uacCount());
  if (JSON.stringify(ops(from)) !== '["inspect","run"]') return fail('run ledger', ops(from));

  // 3 · the registered executable changed (signature fingerprint mismatch): blocked, doctor row, never run.
  task = 'FFFF0000FFFF0000';
  from = mark();
  const row3 = await api.windowsDoctorRows(scheduler);
  const blocked = await api.launchAdminKit('windows-setup.ps1', scheduler);
  record('desktop.schtask.mismatch', { rows: row3, route: blocked.route, ledger: ops(from) });
  if (JSON.stringify(row3) !== '[{"kind":"scheduled-task","status":"fingerprint-mismatch"}]') return fail('mismatch doctor row', row3);
  if (blocked.route !== 'uac' || ops(from).includes('run')) return fail('mismatch must block execution', { route: blocked.route, ops: ops(from) });
  if (JSON.stringify(ops(from)) !== '["inspect","inspect"]') return fail('mismatch ledger', ops(from));

  // 4 · the task was deleted: doctor row absent, the next use offers UAC re-registration.
  task = 'absent';
  from = mark();
  const row4 = await api.windowsDoctorRows(scheduler);
  const offer = await api.launchAdminKit('windows-setup.ps1', scheduler);
  record('desktop.schtask.deleted', { rows: row4, route: offer.route, ledger: ops(from) });
  if (JSON.stringify(row4) !== '[{"kind":"scheduled-task","status":"absent"}]' || offer.route !== 'uac') return fail('deleted task offer', { row4, route: offer.route });
  if (task !== 'absent') return fail('offer must not register by itself', task);
  uacPrompt(offer, true); // the person accepts the offer: the second (and last) UAC of the scene
  if (task !== kitHash || JSON.stringify(ops(from)) !== '["inspect","inspect","uac-prompt","register"]') return fail('re-registration ledger', { task, ops: ops(from) });

  // 5 · UAC declined: only administrator-window input is off; a normal window stays reachable. The kit's decline marker is fixed.
  const declineCommand = windowsKitArgs('windows-setup.ps1', true)[3] ?? '';
  const probe = { build: () => 22621, broker: () => null, signer: () => null, uiAccess: () => null, protocol: () => null, microphone: () => 'Allow' };
  const rows = winPermissionRows(probe, { enabled: true, signers: [], programFiles: ['C:\\Program Files'] });
  const admin = decideWinTarget(rows, { elevated: true, secureDesktop: false });
  const normal = decideWinTarget(rows, { elevated: false, secureDesktop: false });
  record('desktop.schtask.uac-declined', { admin, normal });
  if (!declineCommand.includes("Write-Output 'UAC-DECLINED'; exit 1223")) return fail('decline marker', declineCommand);
  if (JSON.stringify(admin) !== '{"action":"refuse","reason":"admin-window-needs-broker"}' ||
      JSON.stringify(normal) !== '{"action":"allow","via":"helper"}') return fail('restricted mode', { admin, normal });

  // 6 · untrusted input: unknown name, inherited name, injected argument — denied before schtasks is touched.
  task = kitHash;
  from = mark();
  const unknown = await api.runAdminTask('other-task', [], scheduler);
  const inherited = await api.runAdminTask('toString', [], scheduler);
  const injected = await api.runAdminTask('ElanousWindowsSetup', ['-Command', 'calc'], scheduler);
  record('desktop.schtask.denied', { unknown, inherited, injected, ledger: ops(from) });
  if (unknown !== 'denied' || inherited !== 'denied' || injected !== 'denied') return fail('untrusted requests', { unknown, inherited, injected });
  if (ops(from).length) return fail('schtasks touched for untrusted input', ops(from));
  if (uacCount() !== 2) return fail('total UAC prompts', uacCount());
  return null;
}

/** Bundle the real modules with one guard removed (plugin patches the text of win-schtask-elevate.ts) and load the bundle. */
async function mutatedApi(root: string, name: keyof typeof MUTATIONS): Promise<Api | string> {
  const target = MUTATIONS[name];
  const original = readFileSync(ELEVATE_SRC, 'utf8');
  if (!original.includes(target)) return `mutation ${name} does not match the source any more`;
  const dir = join(root, `mutation-${name}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'entry.ts'), `export { launchAdminKit } from ${JSON.stringify(FIRST_RUN_SRC)};\n`
    + `export { windowsDoctorRows } from ${JSON.stringify(DOCTOR_SRC)};\nexport { runAdminTask } from ${JSON.stringify(ELEVATE_SRC)};\n`);
  const built = await Bun.build({
    entrypoints: [join(dir, 'entry.ts')], outdir: join(dir, 'dist'), target: 'bun', external: ['electron'],
    plugins: [{
      name: 'disable-guard',
      setup(build) {
        build.onLoad({ filter: /win-schtask-elevate\.ts$/ }, () => ({ contents: original.replace(target, ''), loader: 'ts' }));
      },
    }],
  });
  if (!built.success) return `mutation ${name} build failed: ${built.logs.map(String).join(' | ')}`;
  return await import(pathToFileURL(join(dir, 'dist/entry.js')).href) as Api;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'rtcu-win-schtask-preelevate',
  title: 'Windows admin task is pre-registered with one UAC, then runs without UAC and rejects tampering',
  async run(ctx) {
    const kitHash = createHash('sha256').update(readFileSync(KIT_SRC)).digest('hex').toUpperCase();
    const record: Record = (kind, data) => ctx.recorder.event(kind, data);
    const real = await exercise({ launchAdminKit, windowsDoctorRows, runAdminTask }, kitHash, record);
    if (real) return { ok: false, diff: real };
    for (const name of Object.keys(MUTATIONS) as Array<keyof typeof MUTATIONS>) {
      const api = await mutatedApi(ctx.universeRoot, name);
      if (typeof api === 'string') return { ok: false, diff: api };
      const red = await exercise(api, kitHash, () => undefined);
      ctx.recorder.event('desktop.schtask.mutation', { name, red: red !== null, first: red });
      if (red === null) return { ok: false, diff: `mutation ${name} stayed green: the scene does not pin the guard` };
    }
    return { ok: true };
  },
}];
