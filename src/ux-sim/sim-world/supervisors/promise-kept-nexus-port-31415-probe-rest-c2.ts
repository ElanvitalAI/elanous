import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHqGate } from '../../../kit/hq-query-gate/index.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const oldModule = `./nexus-port-${DEFAULT_NEXUS_HTTP_PORT}-probe-rest-c2.js`;
const { simWorldScenarios: oldScenes } = await import(oldModule);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `PROMISE-KEPT-NEXUS-PORT-${DEFAULT_NEXUS_HTTP_PORT}-PROBE-REST-C2`,
  title: 'Remote hand bypass counter and zero KPI',
  async run(ctx) {
    const old = await oldScenes[0]!.run(ctx);
    if (!old.ok) return old;
    const home = join(ctx.universeRoot, 'kpi-hand'), root = join(ctx.universeRoot, 'kpi-hq');
    mkdirSync(home, { recursive: true });
    const wrapper = join(home, 'wrapper');
    writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-KPI', home), { mode: 0o700 });
    writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho hop >> "$HOME/hops"\necho done\n', { mode: 0o700 });
    const gate = createHqGate({ stateRoot: () => root, run: async () => ({ kind: 'answered', code: 0, stdout: 'answer', stderr: '', source: 'door', ageMs: 0 }) });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => gate.handle(req) });
    const invoke = async (...args: string[]) => {
      const p = Bun.spawn(['bash', wrapper, ...args], { env: { HOME: home, TMPDIR: home, PATH: home + ':/usr/bin:/bin', ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_GATE_URL: server.url.origin, ELANOUS_HQ_WAIT_SECONDS: '0' }, stdout: 'pipe', stderr: 'pipe' });
      const [rc, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
      return { rc, out, err };
    };
    const pulse = async () => {
      const module = pathToFileURL(resolve(import.meta.dir, '../../../kit/nexus-pulse/index.ts')).href;
      const p = Bun.spawn([process.execPath, '-e', `import { probeNexusPulse } from ${JSON.stringify(module)}; probeNexusPulse(${JSON.stringify(root)});`], { stdout: 'pipe', stderr: 'pipe' });
      const [rc, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
      if (rc) throw Error(err);
      return JSON.parse(readFileSync(join(root, 'loop-agents/guardian/nexus-probes.jsonl'), 'utf8').trim().split('\n').at(-1)!);
    };
    try {
      let row = await pulse();
      if (row.sshFallbacks !== null || row.sshFallbackKpi !== 'unknown') return simWorldFailure(`expected unreported KPI unknown; observed ${JSON.stringify(row)}`);
      const first = await invoke('work', 'next');
      if (first.rc !== 0 || first.out !== 'answer') return simWorldFailure(`expected direct answer; observed ${JSON.stringify(first)}`);
      row = await pulse();
      if (row.sshFallbacks !== 0 || row.sshFallbackKpi !== 'met') return simWorldFailure(`expected sshFallbacks=0 KPI=met; observed ${JSON.stringify(row)}`);
      const write = await invoke('msg', 'post', '--body', 'synthetic');
      if (write.rc !== 0 || !existsSync(join(home, 'hops'))) return simWorldFailure(`expected write SSH fallback; observed ${JSON.stringify(write)}`);
      const counter = join(home, '.elanous/hq-binding/HAND-KPI.ssh');
      const count = existsSync(counter) ? readFileSync(counter).length : 0;
      if (count !== 1) return simWorldFailure(`expected non-read SSH fallback count=1; observed ${count}`);
      const second = await invoke('work', 'next');
      if (second.rc !== 0 || second.out !== 'answer') return simWorldFailure(`expected recovery answer; observed ${JSON.stringify(second)}`);
      row = await pulse();
      if (row.sshFallbacks !== 1 || row.sshFallbackKpi !== 'missed') return simWorldFailure(`expected sshFallbacks=1 KPI=missed; observed ${JSON.stringify(row)}`);
      return { ok: true };
    } finally { server.stop(true); }
  },
}];
