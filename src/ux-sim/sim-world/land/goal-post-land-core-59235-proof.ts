import { mkdtempSync, writeFileSync, readFileSync, utimesSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHqGate } from '../../../kit/hq-query-gate/index.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { callHqTool, formatHqDoorAnswer, type HqDoorRun } from '../../../kit/remote-hand/hq-ledger.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import type { SimWorldScenario } from '../types.js';
import { exerciseHq503Edges } from './hq-503-edge-fixture.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-59235-PROOF',
  title: '503 read recovery through the HQ wrapper',
  async run(ctx) {
    const home = mkdtempSync(join(ctx.universeRoot, 'hq-503-'));
    let status = 200;
    const gate = createHqGate({ run: async q => ({ kind: 'answered', code: 0,
      stdout: formatHqDoorAnswer({ ok: true, result: q.query === 'hq-tool' ? q.runtime : 'next' }),
      stderr: '', ageMs: 0, source: 'door' }) });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => status === 200 ? gate.handle(req) : new Response('unavailable', { status }) });
    try {
      const wrapper = join(home, 'remote-wrapper');
      writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-01', home), { mode: 0o700 });
      writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho hop >> "$HOME/hops"\necho \'ELN-HQ-ANSWER {"ok":true,"result":"fallback"}\'\n', { mode: 0o700 });
      const run: HqDoorRun = async argv => {
        const p = Bun.spawn([...argv], { env: { HOME: home, PATH: home + ':/usr/bin:/bin', ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_GATE_URL: String(server.url).replace(/\/$/, ''), ELANOUS_HQ_FORWARDED: '1', ELANOUS_HQ_WAIT_SECONDS: '0' }, stdout: 'pipe', stderr: 'pipe' });
        const [exit, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
        return { status: exit, stdout, stderr };
      };
      const call = (tool: string, args = {}) => callHqTool(wrapper, tool, args, { surface: 'tui' }, { run, log: () => {} });
      const warm = [await call('account-pace'), await call('llm-state')];
      const pool = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home) + '.gate';
      for (const dir of readdirSync(pool)) for (const name of ['account-pace', 'llm-state']) {
        const path = join(pool, dir, name);
        if (existsSync(path)) utimesSync(path, 0, Date.now() / 1000 - 31);
      }
      status = 503;
      const stale = [await call('account-pace'), await call('llm-state')];
      const fallback = [];
      for (let i = 0; i < 8; i++) fallback.push(await call('msg_list', { to: 'HAND-01' }));
      let limited = '';
      try { await call('msg_list', { to: 'HAND-01' }); } catch (e) { limited = String(e); }
      const hops = readFileSync(join(home, 'hops'), 'utf8').trim().split('\n').length;
      status = 403;
      let denied = '';
      try { await call('msg_list', { to: 'HAND-01' }); } catch (e) { denied = String(e); }
      ctx.recorder.event('hq-503', { warm, stale, fallback, hops, limited, denied });
      if (JSON.stringify(warm) !== '["account-pace","llm-state"]') return { ok: false, reason: 'healthy read changed', diff: JSON.stringify(warm) };
      if (JSON.stringify(stale) !== '["account-pace","llm-state"]' || JSON.stringify(fallback) !== '["fallback","fallback","fallback","fallback","fallback","fallback","fallback","fallback"]' || hops !== 8 || !limited.includes('HQ CLI fallback rate limited')) return { ok: false, reason: '503 snapshot or bounded fallback mismatch', diff: JSON.stringify({ stale, fallback, hops, limited }) };
      if (!denied.includes('HQ gate denied the request')) return { ok: false, reason: '403 refusal changed', diff: denied };
      const edges = await exerciseHq503Edges(ctx.universeRoot);
      ctx.recorder.event('hq-503-edges', edges);
      const expectedFailures = [
        { mode: '403', ok: false, error: 'HqLedgerUnreachable', denied: true, hops: 0 },
        { mode: '404', ok: false, error: 'HqLedgerUnreachable', denied: false, hops: 0 },
        { mode: '429', ok: false, error: 'HqLedgerUnreachable', denied: false, hops: 0 },
        { mode: '500', ok: false, error: 'HqLedgerUnreachable', denied: false, hops: 0 },
        { mode: 'empty', ok: false, error: 'HqLedgerUnreachable', denied: false, hops: 0 },
        { mode: 'broken', ok: false, error: 'HqLedgerUnreachable', denied: false, hops: 0 },
        { mode: 'timeout', ok: false, error: 'HqLedgerUnreachable', denied: false, hops: 0 },
      ];
      if (JSON.stringify(edges.failureRows) !== JSON.stringify(expectedFailures) || edges.write.ok || edges.write.error !== 'HqLedgerIndeterminate' || edges.other.ok || edges.other.error !== 'HqLedgerUnreachable' || edges.failureHops !== 0 || !edges.emptyValue.ok || edges.emptyValue.value !== '') return { ok: false, reason: 'non-503 or write behavior changed', diff: JSON.stringify(edges) };
      const expiry = [
        { seconds: 29, value: 'saved', gateCalls: 0, hops: 0 },
        { seconds: 30, value: 'saved', gateCalls: 1, hops: 0 },
        { seconds: 299, value: 'saved', gateCalls: 1, hops: 0 },
        { seconds: 300, value: 'ssh', gateCalls: 1, hops: 1 },
      ];
      if (JSON.stringify(edges.expiryRows) !== JSON.stringify(expiry) || edges.brokenSnapshot.value !== 'ssh' || edges.futureSnapshot.value !== 'ssh' || edges.expiryHops !== 3) return { ok: false, reason: 'snapshot boundaries or damaged record changed', diff: JSON.stringify(edges) };
      if (JSON.stringify(edges.isolation) !== '["account-a","account-b","holder-b","endpoint-b","account-a","account-b","holder-b","endpoint-b"]') return { ok: false, reason: 'holder, endpoint or account cache crossed', diff: JSON.stringify(edges.isolation) };
      if (JSON.stringify(edges.darwin) !== '["mac-cache","mac-cache","ssh",1]') return { ok: false, reason: 'Darwin stat cache path changed', diff: JSON.stringify(edges.darwin) };
      return { ok: true };
    } finally { server.stop(true); rmSync(home, { recursive: true, force: true }); }
  },
}];
