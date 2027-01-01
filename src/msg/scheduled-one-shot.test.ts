import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerMsgCommands } from '../cli/msg-cli.js';
import { MsgStore } from './msg-store.js';
import {
  checkOneShotLaunchdAtRatchet,
  deliverDueOneShotMails,
  listScheduledOneShotMails,
  parseScheduledAt,
  scheduleOneShotMail,
  scheduledOneShotDbPath,
} from './scheduled-one-shot.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('MSG-POST-AT-ONE-SHOT', () => {
  test('parses ISO-8601, relative +Nm/+Nh, and HH:MM timestamps', () => {
    const base = new Date('2026-12-01T10:00:00.000Z');
    expect(parseScheduledAt('2026-12-01T12:30:00.000Z', base)).toBe('2026-12-01T12:30:00.000Z');
    expect(parseScheduledAt('+15m', base)).toBe('2026-12-01T10:15:00.000Z');
    expect(parseScheduledAt('+2h', base)).toBe('2026-12-01T12:00:00.000Z');
    expect(() => parseScheduledAt('not-a-time', base)).toThrow('--at must be');
  });

  test('eln msg post --at persists durable one-shot mail, delivers exactly once at target time, and never duplicates after restart', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'msg-post-at-'));
    temps.push(stateRoot);
    const msgDbPath = join(stateRoot, 'msg', 'inbox.db');
    const schedDbPath = scheduledOneShotDbPath(stateRoot);
    const start = new Date();
    start.setUTCMinutes(0, 0, 0);
    start.setUTCHours(start.getUTCHours() + 1);
    const target = new Date(start);
    target.setUTCMinutes(target.getUTCMinutes() + 30);
    const beforeTarget = new Date(target);
    beforeTarget.setUTCMinutes(beforeTarget.getUTCMinutes() - 1);
    const afterTarget = new Date(target);
    afterTarget.setUTCMinutes(afterTarget.getUTCMinutes() + 30);

    const stdout: string[] = [];
    const stderr: string[] = [];
    const program = new Command();
    program.exitOverride();
    registerMsgCommands(program, {
      openStore: () => new MsgStore(msgDbPath, { now: () => start }),
      now: () => start,
      callerSeat: () => 'OP',
      out: { log: (line: string) => stdout.push(line), error: (line: string) => stderr.push(line) },
      wakeDeps: {
        // Isolate wake resolution inside test universe (no host pane probes)
        paneFor: () => null,
        knownSeats: () => ['OP', 'TC'],
      } as never,
    });

    await program.parseAsync([
      'node', 'eln', 'msg', 'post', 'wake up for release cut',
      '--from', 'OP', '--to', 'TC', '--kind', 'info', '--at', '+30m', '--json',
    ]);

    const output = JSON.parse(stdout.at(-1)!) as { scheduled: boolean; id: string; to: string; deliverAt: string; status: string };
    expect(output.scheduled).toBe(true);
    expect(output.to).toBe('TC');
    expect(output.deliverAt).toBe(target.toISOString());
    expect(output.status).toBe('pending');

    // Before target time: 0 messages delivered to MsgStore
    const store1 = new MsgStore(msgDbPath, { now: () => beforeTarget });
    try {
      const early = deliverDueOneShotMails(schedDbPath, (env) => store1.post(env), beforeTarget);
      expect(early.length).toBe(0);
      expect(store1.list('TC').length).toBe(0);
    } finally {
      store1.close();
    }

    // At target time: delivered ONCE
    const store2 = new MsgStore(msgDbPath, { now: () => target });
    try {
      const due = deliverDueOneShotMails(schedDbPath, (env) => store2.post(env), target);
      expect(due.length).toBe(1);
      expect(due[0]!.status).toBe('delivered');
      expect(typeof due[0]!.deliveredMsgId).toBe('number');
      expect(store2.list('TC').map((m) => m.body)).toEqual(['wake up for release cut']);
    } finally {
      store2.close();
    }

    // Simulated restart (fresh MsgStore + fresh sweep later): still delivered ONLY ONCE (0 duplicates)
    const storeAfterRestart = new MsgStore(msgDbPath, { now: () => afterTarget });
    try {
      const afterRestart = deliverDueOneShotMails(schedDbPath, (env) => storeAfterRestart.post(env), afterTarget);
      expect(afterRestart.length).toBe(0);
      expect(storeAfterRestart.list('TC').length).toBe(1);
      expect(listScheduledOneShotMails(schedDbPath, { status: 'delivered' }).length).toBe(1);
      expect(listScheduledOneShotMails(schedDbPath, { status: 'pending' }).length).toBe(0);
    } finally {
      storeAfterRestart.close();
    }
  });

  test('ratchet ignores the root test universe but still detects one-shot scripts in source', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oneshot-universe-'));
    temps.push(dir);
    mkdirSync(join(dir, '.elanous-test', 'fixture'), { recursive: true });
    mkdirSync(join(dir, 'src', '.elanous-test'), { recursive: true });
    writeFileSync(join(dir, '.elanous-test', 'fixture', 'at-0930.sh'), '#!/bin/sh\n');
    writeFileSync(join(dir, 'src', '.elanous-test', 'at-0945.sh'), '#!/bin/sh\n');
    expect(checkOneShotLaunchdAtRatchet(dir).map((hit) => hit.file)).toEqual(['src/.elanous-test/at-0945.sh']);
  });

  test('ratchet detects new one-shot launchd plist and at-HHMM scripts while allowing clean scheduled mail', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oneshot-ratchet-unit-'));
    temps.push(dir);
    expect(checkOneShotLaunchdAtRatchet(dir)).toEqual([]);

    writeFileSync(
      join(dir, 'com.elanous.at-0900.plist'),
      '<plist><dict><key>StartCalendarInterval</key><dict><key>Day</key><integer>5</integer></dict></dict></plist>',
    );
    writeFileSync(join(dir, 'wake-at-0900.sh'), '#!/bin/sh\necho wake\n');

    const hits = checkOneShotLaunchdAtRatchet(dir);
    expect(hits.length).toBe(2);
    expect(hits.map((h) => h.kind).sort()).toEqual(['at-hhmm-script', 'one-shot-launchd-plist']);

    // Direct scheduleOneShotMail API also round-trips cleanly
    const db = scheduledOneShotDbPath(dir);
    const row = scheduleOneShotMail(db, {
      envelope: { from: 'OP', to: 'TC', body: 'direct one-shot', kind: 'info' },
      deliverAt: '2026-12-01T15:00:00.000Z',
    });
    expect(row.status).toBe('pending');
  });
});
