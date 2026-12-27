// GRANT-INSTRUCTOR-CONSOLE — desktop instructor view: remaining share · per-seat usage across providers · revoke-one ·
// end-session (revoke all + reset signal to seats) · relay unreachable → stale age, never zeros · student onboarding doctor clear.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { buildOnboardingReport } from '../../../cli/doctor-onboarding.js';
import { settleEndedClassSeats } from '../../../kit/compute-grant/class-ended.js';
import { ClassBundles } from '../../../kit/compute-grant/class-bundle.js';
import { endClassSession, releaseClassSeat } from '../../../kit/compute-grant/cli.js';
import { readSeats, runOnSeat, seatBadge, type SeatEntry } from '../../../kit/compute-grant/client.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { InstructorConsolePoller, makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { inspectClassSession } from '../../../onboarding/class-session-inspection.js';
import type { SimWorldScenario } from '../types.js';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRANT-INSTRUCTOR-CONSOLE',
    title: 'Instructor console: remaining share, per-seat usage across providers, revoke-one, end-session reset signal, and stale age on unreachable relay',
    async run(ctx) {
      let nowMs = Date.parse('2026-12-20T10:00:00.000Z');
      const nowDate = () => new Date(nowMs);
      const futureDate = '2027-01-05T23:59:59.000Z';
      const store = new GrantStore(join(ctx.universeRoot, 'grants.db'), nowDate);
      const audit: GrantAuditRow[] = [];

      const policy = parseGrantPolicy({
        relay: { redeem_per_peer_per_min: 50, redeem_fail_per_peer_per_min: 50, redeem_fail_per_device_per_min: 50 },
        llm_keys: {
          openrouter: {
            management_secret: 'OR_MGMT',
            api_base: 'https://openrouter.test/api',
            key_name_prefix: 'cls',
            max_per_seat_usd: 5,
            codex: { provider_id: 'elanous-openrouter', profile: 'elanous-class', env_key: 'OPENROUTER_API_KEY', model: 'openai/gpt-5-mini', wire_api: 'responses' },
          },
        },
        jobs: {
          'llm-key': { provider: 'openrouter', max_seconds: 60 },
          'text-to-3d': { provider: 'meshy', image: 'meshy-7.5', max_seconds: 60, usd_per_run: 0.20, output_fields: ['modelUrl'] },
        },
      });

      const fakeKeys = new Map<string, ProviderKeyInfo & { disabled: boolean }>();
      let keySeq = 0;
      const keysClient: LlmKeysClient = {
        async create(opts) {
          const hash = `or-hash-${++keySeq}`;
          fakeKeys.set(hash, { hash, name: opts.name, limitUsd: opts.limitUsd, usageUsd: 0, disabled: false, expiresAt: opts.expiresAt });
          return { hash, key: `sk-or-synthetic-${keySeq}` };
        },
        async list() {
          return [...fakeKeys.values()].map((k) => ({ hash: k.hash, name: k.name, limitUsd: k.limitUsd, usageUsd: k.usageUsd, disabled: k.disabled, expiresAt: k.expiresAt }));
        },
        async get(hash) {
          const k = fakeKeys.get(hash);
          return k ? { hash: k.hash, name: k.name, limitUsd: k.limitUsd, usageUsd: k.usageUsd, disabled: k.disabled, expiresAt: k.expiresAt } : null;
        },
        async disable(hash) {
          const k = fakeKeys.get(hash);
          if (k) k.disabled = true;
        },
        async enable(hash) {
          const k = fakeKeys.get(hash);
          if (k) k.disabled = false;
        },
      };

      let callerPeer = '127.0.0.1';
      let relayReachable = true;
      const relay = makeGrantRelay({
        store,
        policy: () => policy,
        adapters: {
          meshy: {
            id: 'meshy',
            async run() {
              return { ok: true as const, output: { modelUrl: 'https://meshy.test/model.glb' }, seconds: 2, costMicros: 200_000 };
            },
          },
        },
        keyFor: async () => 'synthetic-meshy-key',
        llmKeysFor: async () => keysClient,
        peer: () => callerPeer,
        record: (row) => audit.push(row),
        now: () => nowMs,
      });

      const relayOrigin = 'http://127.0.0.1:7461';
      const fetchRelay = async (url: string, init?: RequestInit) => {
        if (!relayReachable) throw new Error('ECONNREFUSED');
        const resolved = url.startsWith('http://') || url.startsWith('https://') ? url : `${relayOrigin}${url}`;
        return relay.handle(new Request(resolved, init));
      };

      try {
        // 1. Create a 3-seat multi-provider session (openrouter + meshy) via ClassBundles
        const primary = store.createGrant({
          label: 'AI Class 101',
          provider: 'openrouter',
          secretRef: 'OR_MGMT',
          budgetMicros: 3_000_000,
          perSeatMicros: 1_000_000,
          expiresAt: futureDate,
          allow: ['llm-key'],
          runsPerHour: 20,
          concurrent: 2,
        });
        const bundles = new ClassBundles(store);
        const publicCode = bundles.share(
          primary,
          3,
          [{ provider: 'meshy', secretRef: 'MESHY_API_KEY', allow: ['text-to-3d'], perSeatMicros: 600_000 }],
          policy.defaults,
        );
        const sessionIds = bundles.grantIds(publicCode);
        assert.equal(sessionIds.length, 2);
        const meshyGrantId = sessionIds[1]!;

        // 2. Redeem 3 synthetic student seats (Alice, Bob, Carol)
        const studentSeats: Record<string, { primary: SeatEntry; meshy: SeatEntry }> = {};
        for (const student of ['Alice', 'Bob', 'Carol']) {
          const r = await fetchRelay(`${relayOrigin}/v1/grant/redeem`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: publicCode, install: `install-${student.toLowerCase()}-001`, name: student }),
          });
          assert.equal(r.status, 200);
          const body = await r.json() as {
            seat: string;
            token: string;
            badge: { from: string; jobs: string[]; left: string; until: string };
            seats?: Array<{ grant: string; seat: string; token: string; badge: { from: string; jobs: string[]; left: string; until: string } }>;
          };
          const meshyExtra = body.seats?.[1];
          assert.ok(meshyExtra, 'bundle redeem must include meshy member seat');
          studentSeats[student] = {
            primary: {
              relay: relayOrigin,
              grant: primary.id,
              seat: body.seat,
              token: body.token,
              from: body.badge.from,
              jobs: body.badge.jobs,
              until: body.badge.until,
              redeemedAt: nowDate().toISOString(),
              benefit: { kind: 'provider-credential', name: body.badge.from, until: body.badge.until },
            },
            meshy: {
              relay: relayOrigin,
              grant: meshyExtra.grant,
              seat: meshyExtra.seat,
              token: meshyExtra.token,
              from: meshyExtra.badge.from,
              jobs: meshyExtra.badge.jobs,
              until: meshyExtra.badge.until,
              redeemedAt: nowDate().toISOString(),
            },
          };
        }
        ctx.recorder.step('three-seats-redeemed');

        // Persist Alice's student seat ledger so onboarding doctor can inspect before and after session end
        const aliceHome = join(ctx.universeRoot, 'alice-home');
        const aliceSeatsPath = join(aliceHome, 'compute-grant', 'seats.json');
        mkdirSync(join(aliceHome, 'compute-grant'), { recursive: true });
        writeFileSync(aliceSeatsPath, JSON.stringify({ seats: [studentSeats.Alice!.primary, studentSeats.Alice!.meshy], pending: [] }));
        const aliceCodexDeps = { home: aliceHome, platform: 'linux' as const, env: {}, protect: () => {} };
        const doctorClassSession = () => buildOnboardingReport({
          platform: 'linux',
          home: aliceHome,
          env: {},
          exists: existsSync,
          run: () => null,
          classSession: () => inspectClassSession(aliceCodexDeps, aliceSeatsPath),
        }, { tools: [], pathDirs: [] }).env.find((row) => row.id === 'class-session');
        assert.equal(doctorClassSession()?.status, 'human');

        // 3. Simulate usage across providers: Alice ($0.25 openrouter + $0.20 meshy), Bob ($0.10 openrouter + $0.20 meshy), Carol ($0.00)
        const aliceOrKey = store.keys(primary.id, { seatId: studentSeats.Alice!.primary.seat })[0]!;
        const bobOrKey = store.keys(primary.id, { seatId: studentSeats.Bob!.primary.seat })[0]!;
        fakeKeys.get(aliceOrKey.provider_hash!)!.usageUsd = 0.25;
        fakeKeys.get(bobOrKey.provider_hash!)!.usageUsd = 0.10;

        const aliceRun = await runOnSeat(studentSeats.Alice!.meshy, 'text-to-3d', { prompt: 'chair' }, fetchRelay);
        assert.equal(aliceRun.ok, true);
        const bobRun = await runOnSeat(studentSeats.Bob!.meshy, 'text-to-3d', { prompt: 'table' }, fetchRelay);
        assert.equal(bobRun.ok, true);
        ctx.recorder.step('usage-recorded');

        // 4. Non-loopback peer is refused
        callerPeer = '203.0.113.50';
        const unauth = await fetchRelay(`${relayOrigin}/v1/grant/instructor?grant=${encodeURIComponent(publicCode)}`);
        assert.equal(unauth.status, 401);
        callerPeer = '127.0.0.1';

        // 5. Poll instructor console JSON via Poller — verify remaining share and per-seat usage across providers
        const poller = new InstructorConsolePoller();
        const livePoll = await poller.poll(fetchRelay, relayOrigin, nowMs, publicCode);
        assert.equal(livePoll.ok, true);
        assert.equal(livePoll.stale, false);
        const sess = livePoll.snapshot!.sessions[0]!;
        assert.equal(sess.grant, primary.id);
        assert.equal(sess.perSeatShare, '$1.60');
        assert.equal(sess.spent, '$0.75');
        assert.equal(sess.remainingShare, '$1.40');
        assert.deepEqual(
          sess.providers.map((p) => ({ provider: p.provider, spent: p.spent, remainingShare: p.remainingShare, perSeatShare: p.perSeatShare })),
          [
            { provider: 'openrouter', spent: '$0.35', remainingShare: '$0.00', perSeatShare: '$1.00' },
            { provider: 'meshy', spent: '$0.40', remainingShare: '$1.40', perSeatShare: '$0.60' },
          ],
        );
        const aliceView = sess.seats.find((s) => s.name === 'Alice')!;
        const bobView = sess.seats.find((s) => s.name === 'Bob')!;
        const carolView = sess.seats.find((s) => s.name === 'Carol')!;
        assert.equal(aliceView.totalUsed, '$0.45');
        assert.equal(aliceView.totalRemaining, '$1.15');
        assert.equal(bobView.totalUsed, '$0.30');
        assert.equal(bobView.totalRemaining, '$1.30');
        assert.equal(carolView.totalUsed, '$0.00');
        assert.equal(carolView.totalRemaining, '$1.60');

        // 6. Open real desktop instructor console HTML in JSDOM and drive Refresh (stale), Revoke now (Bob), and End session
        const htmlRes = await fetchRelay(`${relayOrigin}/instructor?grant=${encodeURIComponent(publicCode)}`);
        assert.equal(htmlRes.status, 200);
        const html = await htmlRes.text();
        const dom = new JSDOM(html, {
          runScripts: 'dangerously',
          url: `${relayOrigin}/instructor?grant=${encodeURIComponent(publicCode)}`,
          beforeParse(win) {
            (win as unknown as { fetch: typeof fetchRelay }).fetch = fetchRelay;
            win.Date.now = () => nowMs;
          },
        });
        try {
          const doc = dom.window.document;
          const initialText = doc.body.textContent ?? '';
          assert.ok(initialText.includes('AI Class 101'));
          assert.ok(initialText.includes('$1.40'));
          assert.ok(initialText.includes('Alice'));
          assert.ok(initialText.includes('$0.45'));
          assert.ok(initialText.includes('Revoke now'));
          assert.ok(initialText.includes('End session'));
          ctx.recorder.step('instructor-view-verified');

          // E1: Relay unreachable -> both Poller and live DOM show stale age, never zeros
          nowMs += 45_000;
          relayReachable = false;
          const stalePoll = await poller.poll(fetchRelay, relayOrigin, nowMs, publicCode);
          assert.equal(stalePoll.ok, false);
          assert.equal(stalePoll.stale, true);
          assert.equal(stalePoll.staleAgeMs, 45_000);
          assert.equal(stalePoll.staleLabel, 'stale (45s ago)');
          assert.equal(stalePoll.snapshot!.sessions[0]!.remainingShare, '$1.40');
          assert.equal(stalePoll.snapshot!.sessions[0]!.seats.find((s) => s.name === 'Alice')!.totalUsed, '$0.45');

          (doc.getElementById('refresh-btn') as HTMLButtonElement).click();
          await flush();
          assert.equal(doc.getElementById('relay-status')?.textContent, 'stale (45s ago)');
          const staleDomText = doc.getElementById('sessions')?.textContent ?? '';
          assert.ok(staleDomText.includes('$1.40'));
          assert.ok(staleDomText.includes('$0.45'));
          relayReachable = true;
          ctx.recorder.step('stale-age-preserved');

          // 7. Click «Revoke now» for Bob in the desktop instructor view -> revokes across all providers
          const revokeBtn = doc.querySelector(`button[data-revoke="${bobView.seatId}"]`) as HTMLButtonElement | null;
          assert.ok(revokeBtn, 'Revoke now button for Bob must be rendered');
          revokeBtn.click();
          await flush();
          assert.equal(fakeKeys.get(bobOrKey.provider_hash!)!.disabled, true);
          assert.equal(doc.querySelector(`button[data-revoke="${bobView.seatId}"]`), null);
          assert.ok((doc.getElementById('sessions')?.textContent ?? '').includes('Revoked'));

          const bobRunAfter = await runOnSeat(studentSeats.Bob!.meshy, 'text-to-3d', { prompt: 'lamp' }, fetchRelay);
          assert.equal(bobRunAfter.ok, false);
          // Idempotent repeat of revoke-seat
          const bobRepeat = await fetchRelay(`${relayOrigin}/v1/grant/instructor/revoke-seat`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ grant: publicCode, seat: bobView.seatId }),
          });
          assert.equal((await bobRepeat.json() as { alreadyRevoked: boolean }).alreadyRevoked, true);
          // Alice is still active
          const aliceBadgeBeforeEnd = await seatBadge(studentSeats.Alice!.primary, fetchRelay, nowDate);
          if (!aliceBadgeBeforeEnd.ok) throw new Error(`expected active Alice badge, got ${aliceBadgeBeforeEnd.code}`);
          assert.equal(aliceBadgeBeforeEnd.badge.status, 'active');
          ctx.recorder.step('single-seat-revoked');

          // 8. Click «End session» in the desktop instructor view -> revokes all seats + emits resetSignal
          const endBtn = doc.querySelector(`button[data-end="${primary.id}"]`) as HTMLButtonElement | null;
          assert.ok(endBtn, 'End session button must be rendered');
          endBtn.click();
          await flush();
          assert.ok((doc.getElementById('sessions')?.textContent ?? '').includes('Session ended · reset signal sent'));
          assert.equal(doc.querySelector(`button[data-end="${primary.id}"]`), null);
        } finally {
          dom.window.close();
        }

        // Verify all seats see resetSignal & withdrawn on /v1/grant/me, and runs are refused
        for (const student of ['Alice', 'Bob', 'Carol']) {
          const b = await seatBadge(studentSeats[student]!.primary, fetchRelay, nowDate);
          if (!b.ok) throw new Error(`expected badge for ${student}, got ${b.code}`);
          assert.equal(b.badge.status, 'revoked');
          assert.equal(b.badge.revoked, true);
          assert.equal((b.badge as { resetSignal?: boolean }).resetSignal, true);
          assert.equal(b.badge.ended, 'withdrawn');
          const runAfterEnd = await runOnSeat(studentSeats[student]!.meshy, 'text-to-3d', { prompt: 'desk' }, fetchRelay);
          assert.equal(runAfterEnd.ok, false);
        }

        // Verify student-side settle + onboarding doctor sees tracked class session clear
        const settled = await settleEndedClassSeats({
          seatsPath: aliceSeatsPath,
          release: async (grant, f) => (await releaseClassSeat({ seatsPath: aliceSeatsPath, codexDeps: aliceCodexDeps, grant, fetch: f })).ok,
          fetch: fetchRelay,
          now: nowDate,
        });
        assert.equal(settled.length, 1);
        assert.equal(settled[0]!.ended, 'withdrawn');
        assert.equal(settled[0]!.cleared, true);
        // Also clear bundled meshy seat via releaseClassSeat
        const meshyRel = await releaseClassSeat({ seatsPath: aliceSeatsPath, codexDeps: aliceCodexDeps, grant: meshyGrantId, fetch: fetchRelay });
        assert.equal(meshyRel.ok, true);
        assert.equal(readSeats(aliceSeatsPath).length, 0);
        assert.equal(doctorClassSession()?.status, 'ok');

        // Verify session-end audit row and idempotent repeat of end-session + CLI endClassSession
        const sessionEndRow = audit.find((r) => r.event === 'session-end');
        assert.ok(sessionEndRow, 'session-end audit row must be recorded');
        assert.equal(sessionEndRow.resetSignal, true);
        const endRepeat = await fetchRelay(`${relayOrigin}/v1/grant/instructor/end-session`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ grant: publicCode }),
        });
        assert.equal(endRepeat.status, 200);
        assert.equal((await endRepeat.json() as { resetSignal: boolean; seatsRevoked: number }).seatsRevoked, 0);

        const cliEnd = await endClassSession({
          store,
          grantId: meshyGrantId,
          keysClient: async () => keysClient,
          auditPath: join(ctx.universeRoot, 'cli-audit.jsonl'),
        });
        assert.equal(cliEnd.exitCode, 0);
        assert.equal(cliEnd.resetSignal, true);
        ctx.recorder.step('session-ended-reset-signal');

        ctx.recorder.event('instructor.console', {
          seats: 3,
          providers: 2,
          staleAgeMs: 45_000,
          resetSignal: true,
          doctorCleared: true,
        });
        ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 8, costUsd: 0.75, timeMs: 45_000 });
        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
