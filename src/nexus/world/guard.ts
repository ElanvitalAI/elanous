// NEXUS · world guard — desired 쓰기는 서명 주체만 (ACTOR-DESIRED-STATE-CONTROL)
//
// 셀 정본: «desired 쓰기 = 서명 주체만 · 쓴 이 = GUARDIAN/OP/대표(KING)».
// 서명 = 주체 키 파일(<stateRoot>/nexus/world/writer-keys/<SUBJECT>.key)로 원장이
// 정규화한 payload 에 찍는 HMAC-SHA256. 원장(store.setDesired)이 이 guard 를
// **원장 안에서** 강제한다 — CLI 를 우회한 쓰기도 거절된다.
// 위조 시도는 'rejected' 사건으로 감사에 남는다(store).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const DESIRED_WRITERS = ['GUARDIAN', 'OP', 'KING'] as const;
export type DesiredWriter = (typeof DESIRED_WRITERS)[number];

export class WorldWriteRejected extends Error {
  readonly code: 'not-a-writer' | 'no-key' | 'bad-signature';
  readonly subject: string;
  constructor(code: WorldWriteRejected['code'], subject: string, why: string) {
    super(`world desired write rejected (${code}): ${why}`);
    this.name = 'WorldWriteRejected';
    this.code = code;
    this.subject = subject;
  }
}

export function isDesiredWriter(subject: string): subject is DesiredWriter {
  return (DESIRED_WRITERS as readonly string[]).includes(subject);
}

/** payload 정규화 — 키 순서 고정(서명·검증이 같은 원문을 본다). */
export function canonicalPayload(payload: Record<string, unknown>): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(payload).sort()) sorted[key] = payload[key];
  return JSON.stringify(sorted);
}

export function writerKeysDir(stateRoot: string): string {
  return join(stateRoot, 'nexus', 'world', 'writer-keys');
}

export function writerKeyPath(stateRoot: string, subject: DesiredWriter): string {
  return join(writerKeysDir(stateRoot), `${subject}.key`);
}

/** 주체 키 발급 — desired 쓰기 주체만. 이미 있으면 그대로(회전은 운영 절차). */
export function issueWriterKey(stateRoot: string, subject: DesiredWriter): string {
  const path = writerKeyPath(stateRoot, subject);
  mkdirSync(dirname(path), { recursive: true });
  try {
    readFileSync(path, 'utf8');
    return path;
  } catch {
    writeFileSync(path, randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
    return path;
  }
}

function readWriterKey(stateRoot: string, subject: string): Buffer {
  return Buffer.from(readFileSync(writerKeyPath(stateRoot, subject as DesiredWriter), 'utf8').trim(), 'utf8');
}

/** CLI 자동 서명 — 주체 키로 찍는다. 키가 없으면 'no-key' 거절. */
export function signDesiredWrite(stateRoot: string, subject: string, payload: Record<string, unknown>): string {
  if (!isDesiredWriter(subject)) {
    throw new WorldWriteRejected('not-a-writer', subject, `subject "${subject}" is not a desired writer (${DESIRED_WRITERS.join('|')})`);
  }
  let key: Buffer;
  try {
    key = readWriterKey(stateRoot, subject);
  } catch {
    throw new WorldWriteRejected('no-key', subject, `no writer key for "${subject}" — issue one first (eln world key issue --subject ${subject})`);
  }
  return createHmac('sha256', key).update(canonicalPayload(payload), 'utf8').digest('hex');
}

/** 원장 내부 검증 — 서명 주체 아니거나 서명이 틀리면 throw(fail-closed). */
export function verifyDesiredWriter(
  stateRoot: string,
  writer: { readonly by: string; readonly signature: string },
  payload: Record<string, unknown>,
): void {
  const expected = signDesiredWrite(stateRoot, writer.by, payload);
  // Treat a missing or non-string signature as an authentication failure, not a
  // TypeError. Callers can then audit every malformed writer consistently.
  if (typeof writer.signature !== 'string') {
    throw new WorldWriteRejected('bad-signature', writer.by, 'signature is missing or malformed');
  }
  const given = Buffer.from(writer.signature, 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, Buffer.from(expected, 'utf8'))) {
    throw new WorldWriteRejected('bad-signature', writer.by, 'signature does not match canonical payload');
  }
}