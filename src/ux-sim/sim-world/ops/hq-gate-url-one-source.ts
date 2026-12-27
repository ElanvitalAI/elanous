// Partial evidence: an already-open mail stream must not pin a formerly current gate,
// and shipped hand wrapper + live mail resolver must follow a synthetic ledger hqGateUrl change.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHqMailClient, fileOutbox, liveHqMailBase } from '../../../kit/remote-hand/hq-mail-client.js';
import { FALLBACK_HQ_MAIL_POLICY } from '../../../kit/remote-hand/hq-mail-policy.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-GATE-URL-ONE-SOURCE',
  title: 'An open mail stream follows a changed gate source',
  async run(ctx) {
    const source = join(ctx.universeRoot, 'gate-source');
    writeFileSync(source, 'https://old.example');
    const calls: string[] = [];
    const client = createHqMailClient({
      seat: 'HAND-1',
      resolveBase: async () => readFileSync(source, 'utf8'),
      door: async () => { throw new Error('offline'); },
      outbox: fileOutbox(join(ctx.universeRoot, 'outbox.jsonl')),
      policy: () => ({ ...FALLBACK_HQ_MAIL_POLICY, keepaliveMs: 20, silenceMs: 5000, reconnectInitialMs: 10, reconnectMaxMs: 20 }),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        calls.push(new URL(String(input)).origin);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => { try { controller.error(new Error('aborted')); } catch { /* closed */ } }, { once: true });
          },
        });
        return new Response(body, { status: 200 });
      }) as typeof fetch,
    });
    const waitFor = async (predicate: () => boolean) => {
      const end = Date.now() + 1000;
      while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
      return predicate();
    };
    try {
      client.start();
      const first = await waitFor(() => calls.length > 0);
      writeFileSync(source, 'https://new.example');
      const followed = await waitFor(() => calls.includes('https://new.example'));
      const ok = first && calls[0] === 'https://old.example' && followed;
      ctx.recorder.event('mail-open-source-change', { calls, ok });
      if (!ok) return simWorldFailure(`mail stream did not follow source: ${calls.join(',')}`, 'mail stream did not follow source');
    } finally { client.stop(); }

    // Shipped entry points: remoteHandWrapper + liveHqMailBase follow a synthetic ledger hqGateUrl change.
    const home = join(ctx.universeRoot, 'shipped-home');
    const bin = join(home, '.local', 'share', 'elanous', 'bin');
    const seats = join(home, 'seats');
    const hqWrapper = join(seats, 'HAND-1', '.hq-bin', 'hand-wrapper');
    const ledger = join(ctx.universeRoot, 'shipped-ledger.json');
    const curlLog = join(ctx.universeRoot, 'shipped-curl.log');
    mkdirSync(bin, { recursive: true });
    mkdirSync(dirname(hqWrapper), { recursive: true });
    writeFileSync(hqWrapper, remoteHandWrapper('maker', 'HAND-1', seats, { gateDomain: 'tail.example' }), { mode: 0o755 });
    writeFileSync(join(bin, 'eln'), `#!/bin/sh\n[ "$*" = "hq lease status --json" ] && exec cat "${ledger}"\nexit 1\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'ssh'), '#!/bin/sh\necho ssh-fallback\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\nwhile [ "$#" -gt 0 ]; do case "$1" in -D) printf 'x-eln-exit: 0\\n' > "$2"; shift ;; -o) printf 'ok\\n' > "$2"; shift ;; http://*|https://*) echo "$1" >> "${curlLog}";; esac; shift; done\necho 200\n`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', HOME: home, TMPDIR: ctx.universeRoot, PATH: `${bin}:/usr/bin:/bin`, ELANOUS_HQ_HOLDER_TTL: '0', ELANOUS_HQ_WAIT_SECONDS: '0' };
    const mailBase = liveHqMailBase(hqWrapper, env);

    writeFileSync(ledger, JSON.stringify({ ok: true, expired: false, record: { holder: 'hq1', hqGateUrl: 'https://ledger-a.example:41001' } }));
    const p1 = Bun.spawnSync(['bash', hqWrapper, 'msg', 'list'], { env });
    const m1 = await mailBase(0);

    writeFileSync(ledger, JSON.stringify({ ok: true, expired: false, record: { holder: 'hq2', hqGateUrl: 'https://ledger-b.example:41002' } }));
    const p2 = Bun.spawnSync(['bash', hqWrapper, 'msg', 'list'], { env });
    const m2 = await mailBase(0);

    const curlUrls = readFileSync(curlLog, 'utf8').trim().split('\n');
    const shippedOk = p1.exitCode === 0 && p2.exitCode === 0
      && curlUrls[0] === 'https://ledger-a.example:41001/hq/q'
      && curlUrls[1] === 'https://ledger-b.example:41002/hq/q'
      && m1 === 'https://ledger-a.example:41001'
      && m2 === 'https://ledger-b.example:41002';
    ctx.recorder.event('shipped-ledger-url-follow', { curlUrls, m1, m2, shippedOk });
    if (!shippedOk) return simWorldFailure(`shipped entry points did not follow ledger URL: curl=${curlUrls.join(',')} mail=${m1}->${m2}`, 'shipped entry points did not follow ledger URL');
    return { ok: true };
  },
}];
