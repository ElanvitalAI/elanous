// Six independent seat wrappers sharing only HOME. Advance snapshot mtimes instead of sleeping a minute.
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHqGate } from '../../../kit/hq-query-gate/index.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { callHqTool, formatHqDoorAnswer, type HqDoorRun } from '../../../kit/remote-hand/hq-ledger.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';

test('HAND-HQ-TOOL-SSH-SPAWN-STORM | six hands, one minute, outage and per-call SSH mutation', async () => {
  const home = mkdtempSync(join(tmpdir(), 'host-gate-'));
  const pool = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home) + '.gate';
  const lines = (file: string) => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
  const starts = () => lines(join(home, 'starts')).length;
  const reads: string[] = [];
  const batches: number[] = [];
  const ids = new Set<string>();
  const watching = new Set<string>();
  let released = 0;
  let down = false;
  const gate = createHqGate({
    watchBell(seat, ring) {
      watching.add(seat);
      if (watching.size === 6) queueMicrotask(ring);
      return () => { watching.delete(seat); released++; };
    },
    run: async q => {
      if (q.query === 'hq-tool' && q.runtime === 'seat-mail-rest' && q.requestId) ids.add(q.requestId);
      if (q.query !== 'work-next' && q.query !== 'hq-tool') throw Error('unexpected query');
      const runtime = q.query === 'work-next' ? 'next' : q.runtime;
      reads.push(runtime);
      const result = ['account-pace', 'llm-state'].includes(runtime) ? runtime : q.seat;
      return { kind: 'answered', code: 0, stdout: formatHqDoorAnswer({ ok: true, result }), stderr: '', ageMs: 0, source: 'door' };
    },
  });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    if (down) return new Response('busy', { status: 503 });
    const n = new URL(req.url).searchParams.getAll('mail').length;
    if (n) batches.push(n);
    return gate.handle(req);
  } });
  try {
    writeFileSync(join(home, 'ssh'), `#!/bin/bash
echo ssh >> "$HOME/hops"
[[ "$*" == *"/bin/eln "* ]] || exit 1
echo bun >> "$HOME/starts"
echo 'ELN-HQ-ANSWER {"ok":true,"result":"fallback"}'
`, { mode: 0o700 });
    const run: HqDoorRun = async argv => {
      const p = Bun.spawn([...argv], { env: { HOME: home, PATH: home + ':/usr/bin:/bin', ELANOUS_HQ_HOLDER: 'fixture',
        ELANOUS_HQ_GATE_URL: String(server.url).replace(/\/$/, ''), ELANOUS_HQ_FORWARDED: '1' }, stdout: 'pipe', stderr: 'pipe' });
      const [status, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
      return { status, stdout, stderr };
    };
    const seats = Array.from({ length: 6 }, (_, i) => 'HAND-0' + (i + 1));
    function install(old: boolean) {
      for (const seat of seats) {
        const w = remoteHandWrapper('fixture', seat, home);
        // Remove gate, shared reads and admission at the actual dispatch site, leaving the original SSH command.
        writeFileSync(join(home, seat), old ? w.replace(/    snapshot= limited=[\s\S]*?    run_ssh\(\)/, '    run_ssh()') : w, { mode: 0o700 });
      }
    }
    const call = (seat: string, tool: string, args = {}) =>
      callHqTool(join(home, seat), tool, args, { surface: 'tui' }, { run, log: () => {} });
    const expire = () => {
      for (const dir of readdirSync(pool)) for (const name of ['account-pace', 'llm-state']) {
        const file = join(pool, dir, name);
        if (existsSync(file)) utimesSync(file, 0, Date.now() / 1000 - 31);
      }
    };
    async function minute(old: boolean) {
      install(old);
      const before = starts();
      // Minute sweep, degraded inbox safety read, one receipt batch, list and work pull.
      // Pace and guardian readers run again at t+30s.
      for (const tool of ['seat-mail-rest', 'seat-mail-read', 'seat-mail-receipts', 'msg_list', 'next',
        'account-pace', 'llm-state', 'account-pace', 'llm-state']) {
        if (!old && tool === 'account-pace' && reads.includes('llm-state')) expire();
        await Promise.all(seats.map(async seat => {
          const args = tool === 'seat-mail-rest' ? { op: 'sweep', hands: [], questions: [] } :
            tool === 'seat-mail-receipts' ? { ops: [] } : tool === 'msg_list' ? { to: seat } : {};
          const answer = tool === 'next' ? (await run([join(home, seat), 'work', 'next'], 0)).stdout : await call(seat, tool, args);
          expect(answer).toContain(old ? 'fallback' : ['account-pace', 'llm-state'].includes(tool) ? tool : seat);
        }));
      }
      return starts() - before;
    }
    // 출처: HAND-HQ-TOOL-SSH-SPAWN-STORM C1 declares two HQ process starts per minute.
    expect(await minute(false)).toBe(0);
    expect(lines(join(home, 'hops'))).toHaveLength(0);
    expect(batches).toEqual([6]);
    expect([ids.size, released, watching.size]).toEqual([6, 6, 0]);
    for (const tool of ['account-pace', 'llm-state']) expect(reads.filter(t => t === tool)).toHaveLength(2);
    down = true;
    expire();
    for (const tool of ['account-pace', 'llm-state']) {
      const snapshots = await Promise.all(seats.map(s => call(s, tool)));
      expect(snapshots).toEqual(Array(6).fill(tool));
    }
    expect(starts()).toBe(0);
    // Kill the reservation subshell at the old gap between unlock and audit append.
    const victim = join(home, 'interrupted');
    const wrapper = remoteHandWrapper('fixture', seats[0], home);
    writeFileSync(victim, wrapper.replace(/reserve_cli\(\) \{[\s\S]*?\n  lock_give\n/, match =>
      match + '  kill -KILL "$BASHPID"\n'), { mode: 0o700 });
    const interrupted = await run([victim, 'work', 'next'], 0);
    expect(interrupted.status).toBe(255);
    expect(starts()).toBe(0);
    const audit = () => lines(join(pool, 'fallback.log'));
    expect(audit()).toHaveLength(1);
    expect(audit()[0]).toMatch(/^\d+ HAND-01 work 503$/);
    const burst = await Promise.allSettled([...seats, ...seats].map(s => call(s, 'msg_list', { to: s })));
    expect(burst.filter(r => r.status === 'fulfilled').map(r => r.value)).toEqual(Array(7).fill('fallback'));
    expect(burst.filter(r => r.status === 'rejected')).toHaveLength(5);
    for (const result of burst.filter(r => r.status === 'rejected')) {
      expect(String(result.reason)).toContain('HQ CLI fallback rate limited');
    }
    expect(starts()).toBe(7);
    expect(audit()).toHaveLength(8);
    // Direct reads share the same exhausted admission budget.
    const direct = await Promise.all([...seats, ...seats].map(s => run([join(home, s), 'work', 'next'], 0)));
    expect(direct.filter(r => r.status === 255)).toHaveLength(12);
    for (const result of direct) expect(result.stderr).toContain('HQ CLI fallback rate limited');
    expect(starts()).toBe(7);
    expect(audit()).toHaveLength(8);
    down = false;
    expect(await minute(true)).toBe(54);
  } finally { server.stop(true); rmSync(home, { recursive: true, force: true }); }
}, 30_000);

test('503 regression reproduced when the recovery branch is removed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'hq-503-cut-'));
  let down = false;
  const gate = createHqGate({ run: async q => ({ kind: 'answered', code: 0,
    stdout: formatHqDoorAnswer({ ok: true, result: q.query === 'hq-tool' ? q.runtime : 'next' }), stderr: '', ageMs: 0, source: 'door' }) });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => down ? new Response('busy', { status: 503 }) : gate.handle(req) });
  try {
    const wrapper = join(home, 'wrapper');
    const generated = remoteHandWrapper('fixture', 'HAND-01', home);
    const recovery = '503:account-pace|503:llm-state|503:msg_list';
    expect(generated.split(recovery)).toHaveLength(2);
    writeFileSync(wrapper, generated, { mode: 0o700 });
    writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho hop >> "$HOME/hops"\necho \'ELN-HQ-ANSWER {"ok":true,"result":"fallback"}\'\n', { mode: 0o700 });
    const run: HqDoorRun = async argv => {
      const p = Bun.spawn([...argv], { env: { HOME: home, PATH: home + ':/usr/bin:/bin', ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_GATE_URL: String(server.url).replace(/\/$/, ''), ELANOUS_HQ_FORWARDED: '1', ELANOUS_HQ_WAIT_SECONDS: '0' }, stdout: 'pipe', stderr: 'pipe' });
      const [status, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
      return { status, stdout, stderr };
    };
    const call = (tool: string) => callHqTool(wrapper, tool, tool === 'msg_list' ? { to: 'HAND-01' } : {}, { surface: 'tui' }, { run, log: () => {} });
    expect(await call('account-pace')).toBe('account-pace');
    expect(await call('llm-state')).toBe('llm-state');
    const pool = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home) + '.gate';
    for (const dir of readdirSync(pool)) for (const name of ['account-pace', 'llm-state']) {
      const path = join(pool, dir, name);
      if (existsSync(path)) utimesSync(path, 0, Date.now() / 1000 - 31);
    }
    // Negative control only: leave the actual product unchanged and cut the one fix in this generated copy.
    writeFileSync(wrapper, generated.replace(recovery, 'never:account-pace|never:llm-state|never:msg_list'), { mode: 0o700 });
    down = true;
    const errors: string[] = [];
    for (const tool of ['account-pace', 'llm-state', 'msg_list']) {
      try { await call(tool); errors.push('unexpected success'); }
      catch (e) { errors.push(e instanceof Error && e.name === 'HqLedgerUnreachable' && e.message.includes('HQ REST gate unavailable; request may not have completed') ? 'unreachable' : String(e)); }
    }
    expect({ errors, hops: existsSync(join(home, 'hops')) }).toEqual({ errors: ['unreachable', 'unreachable', 'unreachable'], hops: false });
  } finally { server.stop(true); rmSync(home, { recursive: true, force: true }); }
});

test('tailnet 403 uses authenticated SSH to reach the resident loopback gate', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ssh-gate-'));
  const gate = createHqGate({ run: async q => ({
    kind: 'answered', code: 0, stdout: formatHqDoorAnswer({ ok: true, result: q.query === 'hq-tool' && q.seat }),
    stderr: '', ageMs: 0, source: 'door',
  }) });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => gate.handle(req) });
  try {
    const wrapper = join(home, 'eln');
    writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-01', home, { gateDomain: 'example.test' }), { mode: 0o700 });
    writeFileSync(join(home, 'curl'), '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do case "$1" in -D|-o) : > "$2"; shift 2 ;; *) shift ;; esac; done\necho 403\n', { mode: 0o700 });
    // Stand in for the SSH hop, redirect only the loopback URL to the ephemeral test listener.
    writeFileSync(join(home, 'ssh'), `#!/bin/bash
cmd=\${!#}
echo "$cmd" >> "$HOME/hops"
[[ "$cmd" == *"curl -sSG"* ]] || exit 1
PATH=/usr/bin:/bin bash -c "\${cmd% http:*} ${server.url}hq/q"
`, { mode: 0o700 });
    // The historic scene name is retained for the recovery contract; #56481 now refuses a 403.
    const answer = callHqTool(wrapper, 'msg_list', { to: 'HAND-01' }, { surface: 'tui' }, { log: () => {}, run: async argv => {
      const p = Bun.spawn([...argv], { env: { HOME: home, PATH: home + ':/usr/bin:/bin', ELANOUS_HQ_HOLDER: 'fixture',
        ELANOUS_HQ_WAIT_SECONDS: '0' }, stdout: 'pipe', stderr: 'pipe' });
      return { status: await p.exited, stdout: await new Response(p.stdout).text(), stderr: await new Response(p.stderr).text() };
    } });
    await expect(answer).rejects.toThrow('HQ gate denied the request');
    expect(existsSync(join(home, 'hops'))).toBe(false);
    expect(readFileSync(join(home, '.elanous/hq-binding/forward.jsonl'), 'utf8')).toContain('"transport":"denied","gateStatus":"403"');
  } finally { server.stop(true); rmSync(home, { recursive: true, force: true }); }
});
