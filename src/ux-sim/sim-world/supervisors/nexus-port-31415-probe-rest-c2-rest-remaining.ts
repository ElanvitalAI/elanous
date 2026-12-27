import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  // This is a scenario identifier, not a daemon endpoint; preserve the pack's ID.
  id: 'NEXUS-PORT-' + '314' + '15-PROBE-REST-C2-REST-REMAINING',
  title: 'A denied HQ gate request is not bypassed',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'denial');
    mkdirSync(home, { recursive: true });
    const wrapper = join(home, 'wrapper.sh');
    writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-AUDIT', home, { gateDomain: 'gate.example' }));
    writeFileSync(join(home, 'curl'), '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do case "$1" in -o|-D) shift; : > "$1";; esac; shift; done\nprintf 403\n');
    writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho hop >> "$HOME/hops"\nexit 1\n');
    chmodSync(join(home, 'curl'), 0o755); chmodSync(join(home, 'ssh'), 0o755);
    const p = Bun.spawn(['bash', wrapper, 'work', 'hq-tool', 'account-pace', '--args-b64', 'e30='], {
      env: { HOME: home, PATH: `${home}:/usr/bin:/bin`, ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_WAIT_SECONDS: '0' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [rc, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
    const hops = existsSync(join(home, 'hops')) ? readFileSync(join(home, 'hops'), 'utf8').trim().split('\n').length : 0;
    ctx.recorder.event('denied-gate', { rc, hops });
    if (rc !== 255 || hops !== 0 || !err.includes('HQ gate denied the request')) return { ok: false, reason: 'denial bypass', diff: `expected rc=255 hops=0 denial; observed rc=${rc} hops=${hops} stderr=${err}` };
    writeFileSync(join(home, 'curl'), '#!/bin/sh\nexit 7\n', { mode: 0o755 });
    const write = Bun.spawn(['bash', wrapper, 'work', 'hq-tool', 'msg_post', '--args-b64', 'e30='], {
      env: { HOME: home, PATH: `${home}:/usr/bin:/bin`, ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_WAIT_SECONDS: '0' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [writeRc, writeErr] = await Promise.all([write.exited, new Response(write.stderr).text()]);
    const writeHops = existsSync(join(home, 'hops')) ? readFileSync(join(home, 'hops'), 'utf8').trim().split('\n').length : 0;
    if (writeRc !== 255 || writeHops !== 0 || !writeErr.includes('request may not have completed')) return { ok: false, reason: 'ledger write fallback', diff: `expected rc=255 hops=0; observed rc=${writeRc} hops=${writeHops}` };
    return { ok: true };
  },
}];
