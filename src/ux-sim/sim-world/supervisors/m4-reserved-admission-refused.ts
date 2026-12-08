// Held hosts refuse new capsule launches (RESERVED-R2-CAPSULE-GATE-1).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M4-RESERVED-ADMISSION-REFUSED',
  title: 'Held hosts refuse new capsule launches',
  async run(ctx) {
    const root = ctx.universeRoot;
    const hop = join(root, 'fake-ssh');
    const scp = join(root, 'fake-scp');
    const log = join(root, 'remote.log');
    writeFileSync(hop, `#!/bin/bash\necho "ssh:$*" >> '${log}'\nexit 0\n`);
    writeFileSync(scp, `#!/bin/bash\necho "scp:$*" >> '${log}'\nexit 0\n`);
    chmodSync(hop, 0o755);
    chmodSync(scp, 0o755);

    const base = loadFleetConductorPolicy();
    const policy = {
      ...base,
      placement: { ...base.placement, sshArgv: [hop], scpArgv: [scp], remoteWork: join(root, 'remote-work') },
    };
    const host = `host-s${ctx.seed}`;
    const openHost = `open-s${ctx.seed}`;
    mkdirSync(join(root, 'resource-facts'), { recursive: true });
    writeFileSync(join(root, 'resource-facts', 'policy.json'), JSON.stringify({
      hosts: {
        [host]: { roles: ['test', 'gate'], health: 'reserved', note: `seed-${ctx.seed}-hold` },
        [openHost]: { roles: ['test', 'gate'], health: 'healthy' },
      },
    }));

    const { ports } = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never, { policy });
    const l = ports.launch(host, `b-${ctx.seed}`, [{ id: 'G1', goal: 'run G1', files: [] }], {});
    const m = ports.launchMission!(host, `m-${ctx.seed}`, 'run G1', { agent: 'codex' }, null);
    if (l.ok || !l.notStarted || !l.detail.includes('reserved')) {
      return { ok: false, reason: 'launch did not return notStarted with reason on held host', diff: JSON.stringify(l) };
    }
    if (m.ok || !('notStarted' in m) || !m.notStarted || !m.detail.includes('reserved')) {
      return { ok: false, reason: 'launchMission did not return notStarted with reason on held host', diff: JSON.stringify(m) };
    }
    if (existsSync(log)) {
      return { ok: false, reason: 'held host invoked remote ssh/scp', diff: readFileSync(log, 'utf8') };
    }
    const okM = ports.launchMission!(openHost, `m-open-${ctx.seed}`, 'run G1', { agent: 'codex' }, null);
    if (!okM.ok) {
      return { ok: false, reason: 'healthy host was unexpectedly refused', diff: JSON.stringify(okM) };
    }
    ctx.recorder.event('reserved-admission-refused', { host, openHost, seed: ctx.seed });
    return { ok: true };
  },
}];
