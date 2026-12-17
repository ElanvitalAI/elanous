import type { spawnSync } from 'node:child_process';
import { hostFacts, pickHost, probeHost } from '../../../guardian-agent/hosts.js';
import { failStreak, isTransportFail, leaseProbeObservations, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import type { SimWorldScenario } from '../types.js';

/** HOST-PROBE-WINDOWS-PATH proof — only ssh is fake; command choice, parsing, the rc carried to the observation and the
 *  transport judgement are production code (src/guardian-agent/hosts.ts · src/kit/host-liveness/observations.ts · its policy). */
type Reply = { status: number | null; stdout?: string; stderr?: string; error?: Error };
function fakeSsh(replies: Reply[]) {
  const commands: string[][] = [];
  const ssh = ((_: string, args: string[]) => { commands.push(args.slice(5)); return replies.shift() ?? { status: null, error: new Error('no reply') }; }) as unknown as typeof spawnSync;
  return { ssh, commands };
}
const online = () => 'online';
// cmd.exe's own words (cp949 on the box, decoded text here): the POSIX script is not runnable on Windows
const CMD_TEXT = '지정된 경로를 찾을 수 없습니다.';
const HOST = 'sim-windows-ledger-host';

export function windowsPathProof() {
  const policy = loadHostObservationPolicy();
  // the guardian pulse's own row builder (pulse.ts hostHealth → leaseProbeObservations) — the rc on the row is what the probe carried
  const rows = (p: Parameters<typeof leaseProbeObservations>[0][number], minute = 0) => leaseProbeObservations([p], `2026-12-17T09:0${minute}:00.000Z`);
  // PowerShell 5.1 by its full System32 path (no pwsh 7 · no PATH lookup) with a base64 UTF-16LE body that is the Windows probe
  const psBody = (argv: string[] | undefined) => {
    const i = argv?.indexOf('-EncodedCommand') ?? -1;
    return argv && i > 0 && argv[0] === 'cmd' && argv[1] === '/c' && /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/u.test(argv[2] ?? '')
      && !argv.some(a => /pwsh/iu.test(a)) ? Buffer.from(argv[i + 1] ?? '', 'base64').toString('utf16le') : '';
  };

  // C1 · U1: POSIX probe answers rc 1 with cmd text → PowerShell 5.1 second call measures the host → healthy, routable
  const win = fakeSsh([{ status: 1, stderr: CMD_TEXT }, { status: 0, stdout: '8\r\n2.00\r\n4194304\r\n10485760\r\n' }]);
  const ok = probeHost(HOST, { ssh: win.ssh, tailnetPresence: online });
  const facts = hostFacts(ok, 0, '2026-12-17T09:00:00.000Z');
  // C2: the remote answered but neither shell measured → rc carried (not transport) · three in a row still streak 0
  const answered = fakeSsh([{ status: 1, stderr: CMD_TEXT }, { status: 1, stderr: 'Get-CimInstance : Access denied' }]);
  const failed = probeHost(HOST, { ssh: answered.ssh, tailnetPresence: online });
  const failedRows = [0, 1, 2].flatMap(m => rows(failed, m));
  const streak = failStreak(failedRows, policy);
  // E1: undecodable / garbled answer with a remote-words 255 (cmd.exe can exit 255) → answered, not a transport fail
  const garbled = fakeSsh([{ status: 255, stderr: '���' }, { status: 255, stderr: '��' }]);
  const g = probeHost(HOST, { ssh: garbled.ssh, tailnetPresence: online });
  // E2: ssh's own refusal → one call only, a transport failure (unchanged)
  const refused = fakeSsh([{ status: 255, stderr: 'ssh: connect to host sim-windows-ledger-host port 22: Connection refused' }]);
  const r = probeHost(HOST, { ssh: refused.ssh, tailnetPresence: online });

  const body = psBody(win.commands[1]);
  const okRow = rows(ok)[0]!;
  const gRow = rows(g)[0]!;
  const rRow = rows(r)[0]!;
  return {
    C1: win.commands.length === 2 && !/powershell/iu.test(win.commands[0]!.join(' ')) && /nproc/u.test(win.commands[0]!.join(' '))
      && body.includes('Win32_Processor') && body.includes('FreePhysicalMemory') && body.includes('ProcessorCount')
      && okRow.signal === 'probe' && okRow.ok === true && ok.reachable === true && ok.ncpu === 8 && ok.load1 === 2 && ok.memAvailGb === 4 && ok.diskFreeMb === 10240,
    C2: failedRows.length === 3 && failedRows.every(o => o.signal === 'probe' && o.ok === false && o.rc === 1 && o.by === 'GUARDIAN' && !isTransportFail(o, policy))
      && streak === 0,
    E1: gRow.ok === false && gRow.rc === 1 && !isTransportFail(gRow, policy),
    E2: refused.commands.length === 1 && rRow.ok === false && rRow.rc === 255 && isTransportFail(rRow, policy)
      && failStreak([0, 1, 2].flatMap(m => rows(r, m)), policy) === 3,
    U1: facts.health === 'healthy' && pickHost([ok]).host === HOST,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-PROBE-WINDOWS-PATH-PROOF',
  title: 'Windows ledger host lease probe — PowerShell path · answered failures are not transport',
  async run(ctx) {
    const checks = windowsPathProof();
    ctx.recorder.event('windows-path-proof', checks);
    const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
    return failed.length ? { ok: false, reason: 'windows-path-unmet', diff: `failed: ${failed.join(', ')}` } : { ok: true };
  },
}];
