import { join } from 'node:path';
import { setGitCommandRunnerForTesting } from '../../../git-fs/runner.js';
import { checkRailInstall } from '../../../kit/elan-organ/rail-install.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-484186',
  title: 'Broken install measurements cannot close the lag incident',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rail-lag');
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: root, policy };
    const now = new Date('2026-12-22T16:46:45.840Z');
    const obs = { at: now.toISOString(), agent: 'tc', organ: 'tc', seat: 'TC', outcome: 'ok' as const, why: 'tick',
      kpi: { seatCellsWaiting: null, oldestCellWaitMin: null, breaches: 0 }, breaches: [], captain: null, membersDown: [], frontRed: null, prescription: null };
    const probe = { repo: root, installed: 'd9e39883d9105659be39532b2f0ba8bafd50be05', io };
    try {
      raise(io, { key: 'rail-install-lag', owner: 'RELEASE-ROCKET', by: 'RELEASE-ROCKET', severity: 'P1', actionRequired: true, detail: 'Operations install lag 62 min' }, now);
      // Fake the external Git process returning a damaged record that previously parsed as zero.
      setGitCommandRunnerForTesting(() => ({ status: 0, stdout: '\n', stderr: '' }));
      const damaged = checkRailInstall(obs, root, now, { run: () => true }, probe);
      if (damaged.kpi.opsInstallLagMin !== null || readIncidents(io)[0]?.state === 'resolved')
        return simWorldFailure('damaged Git output became a measurement or resolved the incident', 'unknown must stay open');
      setGitCommandRunnerForTesting(() => ({ status: 0, stdout: '', stderr: '' }));
      const current = checkRailInstall(obs, root, now, { run: () => true }, probe);
      if (current.kpi.opsInstallLagMin !== 0 || readIncidents(io)[0]?.state !== 'resolved')
        return simWorldFailure('current install did not resolve the incident', 'measured normalization resolves');
      ctx.recorder.event('rail.lag-measurement', { damaged: 'unknown', current: 0 });
      return { ok: true };
    } finally { setGitCommandRunnerForTesting(undefined); }
  },
}];
