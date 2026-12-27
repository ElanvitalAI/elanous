// Partial C2: the wrapper must not hide an SSH loopback query as a direct gate query.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `NEXUS-PORT-${DEFAULT_NEXUS_HTTP_PORT}-PROBE-REST-C2`,
  title: 'Remote hand gate audit distinguishes direct from SSH loopback',
  async run(ctx) {
    for (const mode of ['direct', 'loopback'] as const) {
      const home = join(ctx.universeRoot, mode);
      mkdirSync(home, { recursive: true });
      const wrapper = join(home, 'hand-wrapper');
      writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-AUDIT', home,
        mode === 'direct' ? { gateDomain: 'example.test' } : {}), { mode: 0o700 });
      writeFileSync(join(home, 'hops'), '');
      writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho hop >> "$HOME/hops"\nprintf "HTTP/1.1 200 OK\\r\\nx-eln-exit: 0\\r\\n\\r\\nanswer\\n"\n', { mode: 0o700 });
      writeFileSync(join(home, 'curl'), '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do case "$1" in -D) echo "x-eln-exit: 0" > "$2"; shift ;; -o) echo answer > "$2"; shift ;; esac; shift; done\necho 200\n', { mode: 0o700 });
      const p = Bun.spawnSync(['bash', wrapper, 'work', 'next'], {
        env: { HOME: home, TMPDIR: home, PATH: home + ':/usr/bin:/bin', ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_WAIT_SECONDS: '0' },
      });
      const hops = readFileSync(join(home, 'hops'), 'utf8');
      const audit = JSON.parse(readFileSync(join(home, '.elanous/hq-binding/forward.jsonl'), 'utf8'));
      if (p.exitCode !== 0 || p.stdout.toString().trim() !== 'answer')
        return simWorldFailure(`${mode}: wrapper did not return the gate answer`, 'wrapper failure');
      if (mode === 'direct' && (hops !== '' || audit.transport !== 'gate'))
        return simWorldFailure(`direct: hops=${JSON.stringify(hops)} transport=${audit.transport}`, 'direct gate regression');
      if (mode === 'loopback' && (hops !== 'hop\n' || audit.transport !== 'ssh-gate'))
        return simWorldFailure(`loopback: hops=${JSON.stringify(hops)} transport=${audit.transport}`, 'SSH misclassified');
    }
    return { ok: true };
  },
}];
