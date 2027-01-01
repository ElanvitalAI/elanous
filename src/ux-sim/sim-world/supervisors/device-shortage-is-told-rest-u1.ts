// DEVICE-SHORTAGE-IS-TOLD-REST-U1 — Two features waiting over a day for an unregistered Windows computer produce a shortage notification.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createDeviceList, rightsFor } from '../../../device-door/device-list.js';
import { createWishWait } from '../../../device-door/wish-wait.js';
import { INTERNET_AWAY } from '../../../exec-requests/ask-model.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { RawWork } from '../../../device-door/what-it-sees.js';

const BASE = Date.parse('2026-12-30T10:00:00.000Z');
// source: 내부 문서 `MANUAL-time-and-windows-2026-08-02`
const AFTER_MORE_THAN_DAY = BASE + 24 * 60 * 60_000 + 1;
const NOTIFICATION = 'Windows computer shortage: at least two features have waited more than 24 hours, and no Windows computer is registered.';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DEVICE-SHORTAGE-IS-TOLD-REST-U1',
    title: 'Two features waiting over a day for an unregistered Windows computer produce a shortage notification',
    async run(ctx) {
      try {
        const root = join(ctx.universeRoot, 'device-shortage');
        const devices = createDeviceList(root);
        devices.add('Supervisor phone', 'phone', rightsFor('phone'));
        const wait = createWishWait(root);
        const work: RawWork[] = [
          { id: 'feature-a', text: 'feature-a', status: 'failed', why: INTERNET_AWAY, start: BASE, summary: '', seats: [] },
          { id: 'feature-b', text: 'feature-b', status: 'failed', why: INTERNET_AWAY, start: BASE, summary: '', seats: [] },
        ];
        wait.record({ id: 'feature-a', device: 'Windows computer', sayId: 'a', text: 'feature-a', createdAt: BASE });
        wait.record({ id: 'feature-b', device: 'Windows computer', sayId: 'b', text: 'feature-b', createdAt: BASE });
        await wait.sync({ work, now: BASE, isAway: async () => true, start: async () => { throw new Error('must not retry'); } });

        const first = wait.view(work, AFTER_MORE_THAN_DAY);
        const notification = first.find((item) => item.id === 'device-shortage-windows');
        // C1: the done-when line is checked against an independent literal, not product output.
        assert.equal(notification?.text, NOTIFICATION);
        assert.equal(first.filter((item) => item.text === NOTIFICATION).length, 1);
        // The notification is stable on the next read and does not duplicate itself.
        const second = wait.view(work, AFTER_MORE_THAN_DAY);
        assert.equal(second.filter((item) => item.text === NOTIFICATION).length, 1);

        ctx.recorder.event('windows-computer-shortage-told', {
          waitingFeatures: 2,
          waitedMs: AFTER_MORE_THAN_DAY - BASE,
          registeredWindowsComputers: 0,
          notification: NOTIFICATION,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      }
    },
  },
];
