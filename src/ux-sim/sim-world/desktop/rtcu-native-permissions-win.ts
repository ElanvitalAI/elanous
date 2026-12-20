// RTCU-NATIVE-PERMISSIONS-WIN — the scene. Test universe = fake OS detection values (the external boundary) injected into the
// shipped paths: the doctor (runDesktopHealthDoctor → windowsDoctorRows → winPermissionRows) and the screen-command entry
// (launchNativeHand('win32') → its run gate → startHandSession → each command). The input boundary is a recording backend.
//   U1  broker off (default) · normal window → drive starts, a click is applied · the secure desktop appears mid-run →
//       the next click answers needs_human_secure_desktop and no input is sent · the same when the first input of a batch
//       raises it (re-read before every apply)
//   C1  admin window: broker off / not installed / signer mismatch / user folder / manifest not uiAccess / old protocol → the run is refused before
//       any input · broker on ⊕ Program Files ⊕ our signer ⊕ our protocol → runs · unknown elevation counts as admin
//   E1  secure desktop at start → needs-human · pre-WGC build → refused · dry-run plans stay allowed
//   stop: the app installer stays one-click per-user (perMachine false)
import { readFileSync } from 'node:fs';
import { launchNativeHand, startHandSession, type NativeHandHelper, type Rect, type TargetBinding } from '../../../../apps/desktop/src/computer-use-engine.js';
import { runDesktopHealthDoctor } from '../../../../apps/desktop/src/health-doctor.js';
import { BROKER_PROTOCOL, type BrokerPolicy, type WinPermissionRows, type WinProbe } from '../../../../apps/desktop/src/os-permissions-win.js';
import { engineOptions, fakeBackend, fakeHand, replayBrain, settle } from './rtcu-native-input-engine.js';
import type { SimWorldScenario } from '../types.js';

const PF = 'C:\\Program Files';
const OURS = 'AB12CD34';
const WINDOW: Rect = [0, 0, 640, 480];
type ProbeOver = Partial<{ build: number | null; broker: string | null; signer: string | null; uiAccess: boolean | null; protocol: number | null; mic: string | null }>;
const probe = (o: ProbeOver = {}): WinProbe => ({
  build: () => (o.build === undefined ? 22631 : o.build),
  broker: () => (o.broker === undefined ? `${PF}\\Elanous\\elanous-input-broker.exe` : o.broker),
  signer: () => (o.signer === undefined ? OURS : o.signer),
  uiAccess: () => (o.uiAccess === undefined ? true : o.uiAccess),
  protocol: () => (o.protocol === undefined ? BROKER_PROTOCOL : o.protocol),
  microphone: () => (o.mic === undefined ? 'Allow' : o.mic),
});
const policy = (enabled: boolean): BrokerPolicy => ({ enabled, signers: [OURS], programFiles: [PF] });

async function doctor(p: WinProbe, pol: BrokerPolicy): Promise<WinPermissionRows | null> {
  const rows: unknown[] = [];
  await runDesktopHealthDoctor('local', async () => ({ state: 'up', baseUrl: 'local' }), {
    platform: 'win32', scheduler: async () => 'absent', permissions: { probe: p, policy: pol }, report: row => rows.push(row),
  });
  const row = rows.find((r): r is { kind: 'native-permissions'; rows: WinPermissionRows } => (r as { kind?: string }).kind === 'native-permissions');
  return row?.rows ?? null;
}

/** One drive session through the Windows entry: the fake helper reports the target's integrity and the secure desktop. */
async function drive(p: WinProbe, pol: BrokerPolicy, target: { elevated?: boolean; secureAtStart?: boolean; secureMidRun?: boolean; secureDuringFirstApply?: boolean; elevateDuringFirstApply?: boolean; mode?: 'drive' | 'dry-run' }) {
  let secure = target.secureAtStart ?? false;
  let elevated = target.elevated;
  const base = fakeHand(WINDOW).helper;
  const withIntegrity = (b: TargetBinding | { error: string }) => ('error' in b ? b : { ...b, ...(elevated === undefined ? {} : { elevated }) });
  const helper: NativeHandHelper = { ...base, bind: async app => withIntegrity(await base.bind(app)),
    refresh: async () => withIntegrity(await base.refresh()), secureDesktop: async () => secure };
  const launched = await launchNativeHand('win32', 'signer-a', undefined, { spawnWin: () => helper, winPermissions: { probe: p, policy: pol } });
  const recorded = fakeBackend();
  const applied = recorded.applied;
  // The secure desktop appears while the first input of a batch is being applied (UAC consent raised by that click).
  const backend = { ...recorded.backend, apply: async (cmd: Record<string, unknown>, signal: AbortSignal) => {
    const out = await recorded.backend.apply(cmd, signal);
    if (target.secureDuringFirstApply) secure = true;
    if (target.elevateDuringFirstApply) elevated = true;
    return out;
  } };
  const brain = replayBrain();
  const events: string[] = [];
  const started = await startHandSession(engineOptions({ helper: launched.helper, backend, brain: brain.link }, {
    mode: target.mode ?? 'drive', permissions: launched.permissions, executionGate: () => ({ open: true, reason: 'test universe' }),
    record: kind => events.push(kind) }));
  if (!started.ok) return { start: `${started.reason}${started.detail ? `:${started.detail}` : ''}`, results: [] as string[], applied, events };
  brain.play('computer.commands', { cmds: target.secureDuringFirstApply || target.elevateDuringFirstApply
    ? [{ cmd_id: 'c1', line: 'click 10 10' }, { cmd_id: 'c2', line: 'click 20 20' }, { cmd_id: 'c3', line: 'click 30 30' }]
    : [{ cmd_id: 'c1', line: 'click 10 10' }] });
  await settle();
  if (target.secureMidRun) {
    secure = true;
    brain.play('computer.commands', { cmds: [{ cmd_id: 'c2', line: 'click 20 20' }] });
    await settle();
  }
  const results = brain.ofType('computer.command.results').flatMap(row => ((row.data as { results: Record<string, unknown>[] }).results))
    .map(row => `${row.cmd_id}:${row.ok ? 'ok' : row.error}`);
  return { start: 'ok', results, applied, events };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-PERMISSIONS-WIN',
  title: 'Windows native computer-use: doctor rows and the run gate at the screen-command entry (broker conditions · secure desktop)',
  async run(ctx) {
    const cases: Array<[string, WinProbe, BrokerPolicy, Parameters<typeof drive>[2], string, string[], string[]]> = [
      ['U1 normal window · secure desktop mid-run', probe(), policy(false), { elevated: false, secureMidRun: true }, 'ok', ['c1:ok', 'c2:needs_human_secure_desktop'], ['c1']],
      ['U1 secure desktop raised by the first input of a batch', probe(), policy(false), { elevated: false, secureDuringFirstApply: true }, 'ok', ['c1:ok', 'c2:needs_human_secure_desktop', 'c3:needs_human_secure_desktop'], ['c1']],
      ['C1 target elevated by first apply', probe(), policy(false), { elevated: false, elevateDuringFirstApply: true }, 'ok',
        ['c1:ok', 'c2:permission_refused:admin-window-needs-broker', 'c3:permission_refused:admin-window-needs-broker'], ['c1']],
      ['C1 admin window · broker off', probe(), policy(false), { elevated: true }, 'permission-unverified:admin-window-needs-broker', [], []],
      ['C1 admin window · unknown elevation', probe(), policy(false), {}, 'permission-unverified:admin-window-needs-broker', [], []],
      ['C1 admin window · broker not installed', probe({ broker: null }), policy(true), { elevated: true }, 'permission-unverified:admin-window-needs-broker', [], []],
      ['C1 admin window · signer mismatch', probe({ signer: 'FFFF0000' }), policy(true), { elevated: true }, 'permission-unverified:broker-refused', [], []],
      ['C1 admin window · user folder', probe({ broker: 'C:\\Users\\student\\AppData\\Local\\Programs\\Elanous\\elanous-input-broker.exe' }), policy(true), { elevated: true }, 'permission-unverified:broker-refused', [], []],
      ['C1 admin window · manifest not verified', probe({ uiAccess: null }), policy(true), { elevated: true }, 'permission-unverified:broker-refused', [], []],
      ['C1 admin window · manifest without uiAccess', probe({ uiAccess: false }), policy(true), { elevated: true }, 'permission-unverified:broker-refused', [], []],
      ['C1 admin window · old broker after app update', probe({ protocol: BROKER_PROTOCOL - 1 }), policy(true), { elevated: true }, 'permission-unverified:broker-version-mismatch', [], []],
      ['C1 admin window · signed broker', probe(), policy(true), { elevated: true }, 'ok', ['c1:ok'], ['c1']],
      ['E1 secure desktop at start', probe(), policy(false), { elevated: false, secureAtStart: true }, 'needs-human-secure-desktop', [], []],
      ['E1 pre-WGC Windows', probe({ build: 17763 }), policy(false), { elevated: false }, 'permission-unverified:wgc-unavailable', [], []],
      ['E1 dry-run plans an admin window', probe(), policy(false), { elevated: true, mode: 'dry-run' }, 'ok', ['c1:ok'], []],
    ];
    for (const [name, p, pol, target, wantStart, wantResults, wantApplied] of cases) {
      const got = await drive(p, pol, target);
      const rows = await doctor(p, pol);
      ctx.recorder.event('desktop.native-permissions-win.run', { case: name, start: got.start, results: got.results, applied: got.applied, rows });
      if (!rows || rows['secure-desktop'] !== 'needs-human on detection' || got.start !== wantStart
        || JSON.stringify(got.results) !== JSON.stringify(wantResults) || JSON.stringify(got.applied) !== JSON.stringify(wantApplied)) {
        return { ok: false, reason: `${name}: run gate`, diff: JSON.stringify({ got, rows, want: { wantStart, wantResults, wantApplied } }) };
      }
      if (name.startsWith('U1') && !got.events.includes('hand.needs-human')) return { ok: false, reason: `${name}: no needs-human event`, diff: JSON.stringify(got.events) };
    }
    const rows = await doctor(probe(), policy(false));
    const want = { 'wgc-available': 'yes', uia: 'yes', 'uipi-limited': 'yes', 'uiaccess-broker': 'disabled', microphone: 'granted', 'secure-desktop': 'needs-human on detection' };
    if (JSON.stringify(rows) !== JSON.stringify(want)) return { ok: false, reason: 'doctor rows', diff: JSON.stringify({ rows, want }) };
    // The app stays a one-click per-user install; only the broker (0.4.20) is per-machine.
    const builder = readFileSync(new URL('../../../../apps/desktop/electron-builder.config.cjs', import.meta.url), 'utf8');
    const stop = { oneClick: /oneClick:\s*true/.test(builder), perUser: /perMachine:\s*false/.test(builder) };
    ctx.recorder.event('desktop.native-permissions-win.install-shape', stop);
    return stop.oneClick && stop.perUser ? { ok: true } : { ok: false, reason: 'install shape', diff: JSON.stringify(stop) };
  },
}];
