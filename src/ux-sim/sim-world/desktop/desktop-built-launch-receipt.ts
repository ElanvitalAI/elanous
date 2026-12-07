import { checkReadiness } from '../../../cli/doctor-readiness.js';
import { buildLaunchReceipt, builtLaunchEvent, type BuiltLaunchEvidence } from '../../../../apps/desktop/src/built-launch-receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SELF-DOCTOR-ON-LAUNCH-6',
  title: 'Built Mac launch receipt requires a visible window and green startup Doctor',
  async run(ctx) {
    const head = 'a'.repeat(40);
    const doctor = { ok: true, credentials: [], requiredMissing: [],
      externalCommands: [{ tier: 'required', status: 'found' }],
      readiness: { items: checkReadiness().items.map(({ id }) => ({ id, status: 'ok', evidence: 'synthetic probe' })) } };
    const launch = { buildHead: head, pid: 42, packaged: true, firstRun: true,
      windows: [{ visible: false }, { visible: true }], pageLoaded: true, startupIssues: '',
      doctor: { code: 0, stdout: JSON.stringify(doctor) } };
    const toStdout = (event: object) => builtLaunchEvent + JSON.stringify(event) + '\n';
    const evidence: BuiltLaunchEvidence = {
      head, pid: launch.pid, stdout: toStdout(launch), stderr: 'Synthetic Electron startup log',
      environment: { platform: 'darwin', hostname: 'synthetic', arch: 'arm64', macOS: '15.0', cleanSnapshot: 'synthetic snapshot' },
      artifact: { path: '/Synthetic.app', codeDirectoryHash: 'b'.repeat(40), signingDetails: 'Synthetic signature' },
    };
    const receipt = buildLaunchReceipt(evidence);
    const variants = [
      ['missing startup event', ''],
      ['unexpected second visible window', toStdout({ ...launch, windows: [...launch.windows, { visible: true }] })],
      ['current page has not loaded', toStdout({ ...launch, pageLoaded: false })],
      ['build commit mismatch', toStdout({ ...launch, buildHead: 'b'.repeat(40) })],
      ['Doctor probe unknown', toStdout({ ...launch, doctor: { code: 0, stdout: JSON.stringify({
        ...doctor, readiness: { items: doctor.readiness.items.map((item) => item.id === 'service-file' ? { ...item, status: 'unknown' } : item) },
      }) } })],
    ] as const;
    const unexpectedlyAccepted: string[] = [];
    for (const [name, stdout] of variants) {
      try { buildLaunchReceipt({ ...evidence, stdout }); unexpectedlyAccepted.push(name); }
      catch (error) { ctx.recorder.event('desktop.launch-rejected', { synthetic: true, name, reason: String(error) }); }
    }
    ctx.recorder.event('desktop.launch-receipt', { synthetic: true, receipt });
    const complete = receipt.ok && receipt.windowCount === 1 && receipt.head === evidence.head &&
      receipt.environment === evidence.environment && receipt.artifact === evidence.artifact &&
      receipt.doctor.ok === true && receipt.raw.stdout === evidence.stdout && receipt.raw.stderr === evidence.stderr;
    return complete && !unexpectedlyAccepted.length
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ complete, unexpectedlyAccepted }) };
  },
}];
