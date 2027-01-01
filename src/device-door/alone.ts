// State for an unattended guest room. A connected deciding device ends automatic,
// but never explicitly requested, unattended operation.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { helperTask } from './guest-helper.js';
import type { DoorSources } from './door.js';
import type { RawWork } from './what-it-sees.js';

const marker = (root: string): string => join(root, 'device-door', 'guests-alone');
const ABSENT_MS = 120_000; // not-policy: two minutes without a deciding device

export function setGuestsAlone(root: string, on: boolean): void {
  if (on) {
    mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
    writeFileSync(marker(root), '', { mode: 0o600 });
  } else rmSync(marker(root), { force: true });
}
export const guestsAloneRequested = (root: string): boolean => existsSync(marker(root));

/** Call whenever presence is observed, including while no device is connected. */
export function unattendedSince(start: number) {
  let absentSince = start, present = false;
  return (now: number, decidingDeviceConnected: boolean, requested: boolean): boolean => {
    if (decidingDeviceConnected || present) absentSince = now;
    present = decidingDeviceConnected;
    return requested || (!decidingDeviceConnected && now - absentSince >= ABSENT_MS);
  };
}

const ANSWER = '지금은 도와드릴 분이 없어요. 그림은 바로 그려 드릴게요';
// A conservative allowlist: an unrecognised invitation is never advertised unattended.
const SELF = new Set(['그림', '방명록', '짧은 글', '축하 문장', '번역', '건배사']);
const needsPerson = (text: string): boolean => !!helperTask(text) || /커피|음료|(?:차|물)\s*(?:한\s*잔|마시|주문|주세요|부탁)|\b(?:coffee|drinks?|water|help(?:er)?|tea)\b|택시|의자|외투/iu.test(text);

/** Wrap the actual door sources; no approval is made or changed here. */
export function aloneSources(root: string, sources: DoorSources): DoorSources {
  const replies: RawWork[] = [];
  let state: ReturnType<typeof unattendedSince> | undefined, alone = false;
  return {
    ...sources,
    presence(now, devices) {
      state ??= unattendedSince(now);
      alone = state(now, devices.some((d) => d.may.includes('decide') && d.titles), guestsAloneRequested(root));
      sources.presence?.(now, devices);
    },
    invite() {
      const invite = sources.invite?.();
      return invite && alone ? invite.filter((s) => SELF.has(s.trim())) : invite;
    },
    async start(text, device, place) {
      if (alone && sources.invite?.() && needsPerson(text)) {
        const id = `alone:${randomUUID()}`;
        replies.unshift({ id, text: '안내', status: 'done', start: Date.now(), summary: '', seats: [], helperLine: ANSWER });
        if (replies.length > 200) replies.pop(); // not-policy: bounded recent private replies
        return id;
      }
      return sources.start(text, device, place);
    },
    async work(all) { return [...replies, ...await sources.work(all)]; },
  };
}
