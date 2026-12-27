// PROMISE-KEPT-HQ-GATE-URL-ONE-SOURCE — Hand wrapper and live mail client follow the ledger HQ gate URL and fall back to env then pinned default
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHqMailClient, fileOutbox, liveHqMailBase } from '../../../kit/remote-hand/hq-mail-client.js';
import { FALLBACK_HQ_MAIL_POLICY, liveHqMailPolicy } from '../../../kit/remote-hand/hq-mail-policy.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import expected from './promise-kept-hq-gate-url-one-source.fixture.json';

function setupFakeHome(root: string, name: string, ledgerPath: string, curlLog: string) {
  const home = join(root, name);
  const bin = join(home, '.local', 'share', 'elanous', 'bin');
  const seats = join(home, 'seats');
  const hqWrapper = join(seats, 'HAND-1', '.hq-bin', 'hand-wrapper');
  mkdirSync(bin, { recursive: true });
  mkdirSync(dirname(hqWrapper), { recursive: true });
  writeFileSync(hqWrapper, remoteHandWrapper('maker', 'HAND-1', seats, { gateDomain: 'tail.example' }), { mode: 0o755 });
  writeFileSync(join(bin, 'eln'), `#!/bin/sh\n[ "$*" = "hq lease status --json" ] && exec cat "${ledgerPath}"\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\necho ssh-fallback\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(bin, 'curl'), `#!/bin/sh\nwhile [ "$#" -gt 0 ]; do case "$1" in -D) printf 'x-eln-exit: 0\\n' > "$2"; shift ;; -o) printf 'ok\\n' > "$2"; shift ;; http://*|https://*) echo "$1" >> "${curlLog}";; esac; shift; done\necho 200\n`, { mode: 0o755 });
  return { home, bin, hqWrapper };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-HQ-GATE-URL-ONE-SOURCE',
    title: 'Hand wrapper and live mail client follow the ledger HQ gate URL and fall back to env then pinned default',
    async run(ctx) {
      const ledgerPath = join(ctx.universeRoot, 'ledger.json');
      const curlLog = join(ctx.universeRoot, 'curl.log');
      writeFileSync(curlLog, '');

      // 1. Hand wrapper: ledger URL wins over ELANOUS_HQ_GATE_URL, follows ledger change, falls back to env then pinned default.
      const w = setupFakeHome(ctx.universeRoot, 'wrapper-home', ledgerPath, curlLog);
      const baseEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test', HOME: w.home, TMPDIR: ctx.universeRoot, PATH: `${w.bin}:/usr/bin:/bin`, ELANOUS_HQ_HOLDER_TTL: '0', ELANOUS_HQ_WAIT_SECONDS: '0' };

      writeFileSync(ledgerPath, JSON.stringify({ ok: true, expired: false, record: { holder: 'hq1', hqGateUrl: 'https://gate-one.example:41001' } }));
      const r1 = Bun.spawnSync(['bash', w.hqWrapper, 'msg', 'list'], { env: { ...baseEnv, ELANOUS_HQ_GATE_URL: 'https://env-override.example:42000' } });

      writeFileSync(ledgerPath, JSON.stringify({ ok: true, expired: false, record: { holder: 'hq2', hqGateUrl: 'https://gate-two.example:41002' } }));
      const r2 = Bun.spawnSync(['bash', w.hqWrapper, 'msg', 'list'], { env: { ...baseEnv, ELANOUS_HQ_GATE_URL: 'https://env-override.example:42000' } });

      writeFileSync(ledgerPath, JSON.stringify({ ok: true, expired: false, record: { holder: 'hq2', hqGateUrl: '' } }));
      const r3 = Bun.spawnSync(['bash', w.hqWrapper, 'msg', 'list'], { env: { ...baseEnv, ELANOUS_HQ_GATE_URL: 'https://env-fallback.example:42000' } });
      const r4 = Bun.spawnSync(['bash', w.hqWrapper, 'msg', 'list'], { env: baseEnv });

      const wrapperUrls = readFileSync(curlLog, 'utf8').trim().split('\n');
      const expectedWrapper = [
        'https://gate-one.example:41001/hq/q',
        'https://gate-two.example:41002/hq/q',
        'https://env-fallback.example:42000/hq/q',
        expected.pinnedWrapperUrl,
      ];
      ctx.recorder.step('wrapper-ledger-and-fallbacks');
      ctx.recorder.event('wrapper-urls', { exitCodes: [r1.exitCode, r2.exitCode, r3.exitCode, r4.exitCode], wrapperUrls });
      if ([r1, r2, r3, r4].some(r => r.exitCode !== 0) || JSON.stringify(wrapperUrls) !== JSON.stringify(expectedWrapper)) {
        return simWorldFailure(`wrapper urls mismatch: got ${JSON.stringify(wrapperUrls)} expected ${JSON.stringify(expectedWrapper)}`, 'wrapper did not follow ledger/fallbacks');
      }

      // 2. Live mail client: open stream through liveHqMailBase follows synthetic ledger URL change.
      const m = setupFakeHome(ctx.universeRoot, 'mail-home', ledgerPath, curlLog);
      const mailLedger = join(ctx.universeRoot, 'mail-ledger.json');
      writeFileSync(join(m.bin, 'eln'), `#!/bin/sh\n[ "$*" = "hq lease status --json" ] && exec cat "${mailLedger}"\nexit 1\n`, { mode: 0o755 });
      writeFileSync(mailLedger, JSON.stringify({ ok: true, expired: false, record: { holder: 'hq1', hqGateUrl: 'https://gate-one.example:41001' } }));
      const mailEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test', HOME: m.home, TMPDIR: ctx.universeRoot, PATH: `${m.bin}:/usr/bin:/bin`, ELANOUS_HQ_GATE_URL: 'https://env-override.example:42000' };
      const streamOrigins: string[] = [];
      const client = createHqMailClient({
        seat: 'HAND-1',
        resolveBase: liveHqMailBase(m.hqWrapper, mailEnv),
        door: async () => { throw new Error('offline'); },
        outbox: fileOutbox(join(ctx.universeRoot, 'mail-outbox.jsonl')),
        policy: () => ({ ...FALLBACK_HQ_MAIL_POLICY, keepaliveMs: 25, silenceMs: 10_000, reconnectInitialMs: 10, reconnectMaxMs: 20 }),
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          streamOrigins.push(new URL(String(input)).origin);
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener('abort', () => { try { controller.error(new Error('aborted')); } catch { /* closed */ } }, { once: true });
            },
          });
          return new Response(body, { status: 200 });
        }) as typeof fetch,
      });
      const waitFor = async (predicate: () => boolean, ms: number) => {
        const end = Date.now() + ms;
        while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
        return predicate();
      };
      try {
        client.start();
        const sawFirst = await waitFor(() => streamOrigins.includes('https://gate-one.example:41001'), 2000);
        writeFileSync(mailLedger, JSON.stringify({ ok: true, expired: false, record: { holder: 'hq2', hqGateUrl: 'https://gate-two.example:41002' } }));
        await new Promise(resolve => setTimeout(resolve, liveHqMailPolicy().holderAskMinMs + 100));
        utimesSync(hostPathAbsolute(hostPath('hq', { id: 'holder' }), m.home), 0, 0);
        const sawSecond = await waitFor(() => streamOrigins.includes('https://gate-two.example:41002'), 2000);
        ctx.recorder.step('live-mail-stream-follows-ledger');
        ctx.recorder.event('mail-stream-origins', { sawFirst, sawSecond, streamOrigins });
        if (!sawFirst || !sawSecond || streamOrigins[0] !== 'https://gate-one.example:41001') {
          return simWorldFailure(`live mail stream did not follow ledger: ${JSON.stringify(streamOrigins)}`, 'live mail stream did not follow ledger');
        }
      } finally { client.stop(); }

      // 3. Live mail resolver fallback when ledger value is empty: ELANOUS_HQ_GATE_URL then pinned default.
      const f1 = setupFakeHome(ctx.universeRoot, 'fallback-env-home', ledgerPath, curlLog);
      const envFallback = await liveHqMailBase(f1.hqWrapper, { NODE_ENV: 'test', HOME: f1.home, TMPDIR: ctx.universeRoot, PATH: `${f1.bin}:/usr/bin:/bin`, ELANOUS_HQ_GATE_URL: 'https://env-fallback.example:42000' })(0);
      const f2 = setupFakeHome(ctx.universeRoot, 'fallback-pin-home', ledgerPath, curlLog);
      const pinnedFallback = await liveHqMailBase(f2.hqWrapper, { NODE_ENV: 'test', HOME: f2.home, TMPDIR: ctx.universeRoot, PATH: `${f2.bin}:/usr/bin:/bin` })(0);
      ctx.recorder.step('live-mail-fallbacks');
      ctx.recorder.event('mail-fallbacks', { envFallback, pinnedFallback });
      if (envFallback !== 'https://env-fallback.example:42000' || pinnedFallback !== expected.pinnedBaseUrl) {
        return simWorldFailure(`mail fallbacks mismatch: env=${envFallback} pinned=${pinnedFallback}`, 'live mail fallback mismatch');
      }

      return { ok: true };
    },
  },
];
