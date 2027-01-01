// A-NOTICE-SAYS-IT-ARRIVED — For each question: called at, taken by Apple at, looked at, answered on which device
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { claimPhoneInvite, makePhoneInvite } from '../../../auth/phone-keys.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { registerRequestDevice } from '../../../nexus/api/request-device.js';
import { _setNoticeDoorForTest, NoticeDoor } from '../../../notices/notice-door.js';
import { NoticeLedger } from '../../../notices/notice-ledger.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import { handleNotices } from '../../../notices/notices-api.js';
import type { PushSubscriptionRecord } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOME = 'https://home.example.ts.net';
const AUTH = { bearerToken: 'owner-key', relayHostChannelMember: () => ({ memberId: 'member-a' }) };
const SECRET_QUESTION = 'Confidential Board Question 42';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'A-NOTICE-SAYS-IT-ARRIVED',
    title: 'For each question: called at, taken by Apple at, looked at, answered on which device',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'a-notice-says-it-arrived');
      mkdirSync(dir, { recursive: true });
      const dbPath = join(dir, 'outbound_deliveries.db');
      setElanousConfigDir(dir);
      const ledger = new NoticeLedger(dbPath);
      const { road } = noticePolicy();
      let now = Date.parse('2026-12-28T03:00:00Z'); // 12:00 KST
      let pushMode: 'taken' | 'refused' = 'taken';
      const phones: PushSubscriptionRecord[] = [{
        id: 'p1',
        subscription: { endpoint: `iphone:${'a'.repeat(32)}`, keys: { p256dh: '', auth: '' } },
        kind: 'phone',
        label: 'Phone-A',
        createdAt: now,
      }];
      const door = new NoticeDoor(ledger, {
        now: () => now,
        subscriptions: () => phones,
        push: async () => pushMode === 'taken'
          ? { attempted: 1, delivered: 1, quiet: 0, removed: 0, errors: [] }
          : { attempted: 1, delivered: 0, quiet: 0, removed: 0, errors: [{ id: 'p1', reason: 'BadDeviceToken' }] },
      });
      _setNoticeDoorForTest(door);
      const pass = async (ms: number) => { now += ms; await door.tick(); };

      try {
        door.phoneIn('Asia/Seoul');
        const inv1 = makePhoneInvite({ dir, headquarters: true });
        const phoneA = claimPhoneInvite(inv1.code, 'Phone-A', { dir, device: 'Phone-A' })!;
        const inv2 = makePhoneInvite({ dir, headquarters: true });
        const phoneB = claimPhoneInvite(inv2.code, 'Phone-B', { dir, device: 'Phone-B' })!;

        // 1. Taken by Apple, opened via /v1/notices/open, answered by Phone-A, late answer by Phone-B
        door.happened({
          key: 'q-taken',
          kind: 'approval',
          place: 'chat:1',
          url: '/app/chat/?session=1',
          name: SECRET_QUESTION,
          answer: () => undefined,
        });
        await pass(road.settle_ms);
        const calledIso = new Date(now).toISOString();

        now += 5_000;
        const openReq = new Request(`${HOME}/v1/notices/open`, {
          method: 'POST',
          headers: { authorization: `Bearer ${phoneA.key}` },
          body: JSON.stringify({ key: 'q-taken' }),
        });
        registerRequestDevice(openReq, 'Phone-A');
        const openRes = await handleNotices(openReq, AUTH);
        if (openRes.status !== 200) return simWorldFailure('open should return 200', `open returned ${openRes.status}`);
        const openedIso = new Date(now).toISOString();

        now += 3_000;
        const ansReq1 = new Request(`${HOME}/v1/notices/answer`, {
          method: 'POST',
          headers: { authorization: `Bearer ${phoneA.key}` },
          body: JSON.stringify({ key: 'q-taken', yes: true }),
        });
        registerRequestDevice(ansReq1, 'Phone-A');
        const ansRes1 = await handleNotices(ansReq1, AUTH);
        if (ansRes1.status !== 200) return simWorldFailure('first answer should return 200', `first answer returned ${ansRes1.status}`);
        const answeredIso = new Date(now).toISOString();

        now += 1_000;
        const ansReq2 = new Request(`${HOME}/v1/notices/answer`, {
          method: 'POST',
          headers: { authorization: `Bearer ${phoneB.key}` },
          body: JSON.stringify({ key: 'q-taken', yes: false }),
        });
        registerRequestDevice(ansReq2, 'Phone-B');
        const ansRes2 = await handleNotices(ansReq2, AUTH);
        if (ansRes2.status !== 409) return simWorldFailure('second answer should return 409', `second answer returned ${ansRes2.status}`);
        const lateIso = new Date(now).toISOString();

        // 2. Refused by Apple
        pushMode = 'refused';
        door.happened({ key: 'q-refused', kind: 'approval', place: 'chat:2', url: '/app/chat/?session=2', name: SECRET_QUESTION });
        await pass(road.settle_ms);

        // 3. Night-time (quiet hours)
        now = Date.parse('2026-12-28T15:00:00Z'); // 00:00 KST
        door.ledger.saveSettings({ computer: true, phone: true, quiet: { on: true, from: '23:00', to: '08:00' } });
        door.phoneIn('Asia/Seoul');
        door.happened({ key: 'q-night', kind: 'decision', place: 'decision', url: '/app/home/', name: SECRET_QUESTION });
        await pass(road.settle_ms);

        // 4. Never called
        door.happened({ key: 'q-never', kind: 'approval', place: 'chat:3', url: '/app/chat/?session=3', name: SECRET_QUESTION });

        const why = async (key: string) => {
          const proc = spawnElanousBun(['notices', 'why', key], {
            stateDir: dir, env: { ...process.env, CONATUS_DATA_DIR: dir }, stdout: 'pipe', stderr: 'pipe',
          });
          const text = await new Response(proc.stdout).text();
          const error = await new Response(proc.stderr).text();
          const code = await proc.exited;
          return { ok: code === 0, text: code === 0 ? text : `exit ${code}: ${error}` };
        };
        const taken = await why('q-taken');
        const refused = await why('q-refused');
        const night = await why('q-night');
        const never = await why('q-never');

        if (!taken.ok || !taken.text.startsWith('Apple accepted the notification (acceptance does not confirm delivery to the screen; iOS Focus cannot be seen by us).')) {
          return simWorldFailure('taken lead line mismatch', `got: ${taken.text.split('\n')[0]}`);
        }
        if (!taken.text.includes(`called: ${calledIso}`) || !taken.text.includes(`apple: accepted at ${calledIso}`) || !taken.text.includes(`opened: ${openedIso}`) || !taken.text.includes(`answered: answered-in-list at ${answeredIso} on Phone-A`)) {
          return simWorldFailure('taken timestamps or answering device mismatch', taken.text);
        }
        if (!taken.text.includes(`late: ${lateIso} on Phone-B (ignored; already answered)`)) {
          return simWorldFailure('late second device missing', taken.text);
        }
        if (!refused.ok || !refused.text.startsWith('Refused by Apple: BadDeviceToken.')) {
          return simWorldFailure('refused lead line mismatch', `got: ${refused.text.split('\n')[0]}`);
        }
        if (!night.ok || !night.text.startsWith('Quiet hours: held until morning (not called).') || !night.text.includes('called: never')) {
          return simWorldFailure('night-time lead line mismatch', night.text);
        }
        if (!never.ok || !never.text.startsWith('Not called:') || !never.text.includes('called: never')) {
          return simWorldFailure('never-called lead line mismatch', never.text);
        }
        for (const out of [taken.text, refused.text, night.text, never.text]) {
          if (out.includes(SECRET_QUESTION)) {
            return simWorldFailure('question content leaked into notice explanation', out);
          }
        }

        ctx.recorder.event('notice-why-verified', {
          taken: true,
          refused: true,
          night: true,
          never: true,
          answeredDevice: 'Phone-A',
          lateDevice: 'Phone-B',
        });
        return { ok: true };
      } finally {
        _setNoticeDoorForTest(undefined);
        resetElanousConfigDir();
        ledger.close();
      }
    },
  },
];
