// ── cred-slot-registry — 사용자 선언 자격증명 슬롯 등록부 (CRED-TYPESAFE-SLOT) ──
//
// 내장 `CREDENTIAL_SLOT_DEFINITIONS` 외에 `eln cred declare <id> --type static-key --env <ENV>`
// 로 예약된 사용자 선언 슬롯을 `cred-slots.json`(0600) 에 저장·조회한다.
// OAuth/회전 로그인 패턴은 선언 단계에서도 거부해 11-16 보안 울타리를 유지한다.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDir } from '../../../elanous-config-dir.js';

export type DeclaredCredentialSlotType = 'static-key';
export type DeclaredCredentialTransfer = 'encrypted-bundle' | 'none';

export interface DeclaredCredentialSlot {
  readonly id: `cred:${string}.${string}`;
  readonly service: string;
  readonly field: string;
  readonly label: string;
  readonly type: DeclaredCredentialSlotType;
  readonly env: string;
  readonly verify: string;
  readonly transfer: DeclaredCredentialTransfer;
  readonly declaredAt: string;
}

export interface DeclareCredentialSlotInput {
  readonly id: string;
  readonly type: string;
  readonly env: string;
  readonly verify?: string;
  readonly transfer?: string;
  readonly label?: string;
  readonly now?: () => Date;
}

interface DeclaredSlotsFile {
  version: 1;
  slots: DeclaredCredentialSlot[];
}

const CANONICAL_SLOT_RE = /^cred:([a-z0-9][a-z0-9-]*)\.([a-zA-Z][a-zA-Z0-9_-]*)$/;
const SHORTHAND_PAIR_RE = /^([a-z0-9][a-z0-9-]*)\.([a-zA-Z][a-zA-Z0-9_-]*)$/;
const SHORTHAND_SERVICE_RE = /^([a-z0-9][a-z0-9-]*)$/;
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{0,127}$/;
const ROTATING_LOGIN_SLOT_RE = /^cred:(?:codex|claude|anthropic|chatgpt|grok)(?:[-.]|$)|oauth|refresh|session|login/i;

export function declaredCredentialSlotsPath(): string {
  return join(getElanousConfigDir(), 'cred-slots.json');
}

export function normalizeDeclaredSlotId(rawId: string): { id: `cred:${string}.${string}`; service: string; field: string } {
  const trimmed = rawId.trim();
  let canonical: string;
  let service: string;
  let field: string;

  const fullMatch = CANONICAL_SLOT_RE.exec(trimmed);
  if (fullMatch) {
    canonical = trimmed;
    service = fullMatch[1]!;
    field = fullMatch[2]!;
  } else {
    const pairMatch = SHORTHAND_PAIR_RE.exec(trimmed);
    if (pairMatch) {
      service = pairMatch[1]!;
      field = pairMatch[2]!;
      canonical = `cred:${service}.${field}`;
    } else {
      const svcMatch = SHORTHAND_SERVICE_RE.exec(trimmed);
      if (!svcMatch) {
        throw new Error('ELANOUS_CREDENTIAL_SLOT_ID_INVALID');
      }
      service = svcMatch[1]!;
      field = 'api_key';
      canonical = `cred:${service}.${field}`;
    }
  }

  if (ROTATING_LOGIN_SLOT_RE.test(canonical)) {
    throw new Error('ELANOUS_CREDENTIAL_SLOT_ROTATING_LOGIN_NOT_DECLARABLE');
  }

  return { id: canonical as `cred:${string}.${string}`, service, field };
}

function readDeclaredSlotsFile(filePath: string): DeclaredCredentialSlot[] {
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<DeclaredSlotsFile>;
    if (!Array.isArray(parsed.slots)) return [];
    return parsed.slots.filter((entry): entry is DeclaredCredentialSlot => (
      Boolean(entry)
      && typeof entry.id === 'string'
      && CANONICAL_SLOT_RE.test(entry.id)
      && !ROTATING_LOGIN_SLOT_RE.test(entry.id)
      && typeof entry.service === 'string'
      && typeof entry.field === 'string'
      && entry.type === 'static-key'
      && typeof entry.env === 'string'
      && ENV_NAME_RE.test(entry.env)
      && (entry.transfer === 'encrypted-bundle' || entry.transfer === 'none')
      && typeof entry.verify === 'string'
    ));
  } catch {
    return [];
  }
}

function writeDeclaredSlotsFile(filePath: string, slots: readonly DeclaredCredentialSlot[]): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload: DeclaredSlotsFile = { version: 1, slots: [...slots] };
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmpPath, filePath);
}

/** 현재 configDir 의 사용자 선언 슬롯 목록을 읽는다(값은 다루지 않음). */
export function listDeclaredCredentialSlots(): DeclaredCredentialSlot[] {
  return readDeclaredSlotsFile(declaredCredentialSlotsPath());
}

export function findDeclaredCredentialSlot(id: string): DeclaredCredentialSlot | undefined {
  if (!CANONICAL_SLOT_RE.test(id)) return undefined;
  return listDeclaredCredentialSlots().find((slot) => slot.id === id);
}

/** 새 사용자 선언 슬롯을 등록(또는 동일 id 갱신)한다. */
export function declareCredentialSlot(input: DeclareCredentialSlotInput): DeclaredCredentialSlot {
  const { id, service, field } = normalizeDeclaredSlotId(input.id);
  if (input.type !== 'static-key') {
    throw new Error('ELANOUS_CREDENTIAL_SLOT_TYPE_UNSUPPORTED');
  }
  const env = input.env.trim();
  if (!ENV_NAME_RE.test(env)) {
    throw new Error('ELANOUS_CREDENTIAL_SLOT_ENV_INVALID');
  }
  const transfer = (input.transfer ?? 'encrypted-bundle').trim();
  if (transfer !== 'encrypted-bundle' && transfer !== 'none') {
    throw new Error('ELANOUS_CREDENTIAL_SLOT_TRANSFER_INVALID');
  }
  const verify = (input.verify ?? 'none').trim();
  if (!verify || verify.length > 200 || /[\r\n\0]/.test(verify)) {
    throw new Error('ELANOUS_CREDENTIAL_SLOT_VERIFY_INVALID');
  }
  const label = (input.label?.trim() || service);
  if (label.length > 120 || /[\r\n\0]/.test(label)) {
    throw new Error('ELANOUS_CREDENTIAL_SLOT_LABEL_INVALID');
  }

  const slot: DeclaredCredentialSlot = {
    id,
    service,
    field,
    label,
    type: 'static-key',
    env,
    verify,
    transfer,
    declaredAt: (input.now ?? (() => new Date()))().toISOString(),
  };

  const filePath = declaredCredentialSlotsPath();
  const existing = readDeclaredSlotsFile(filePath).filter((entry) => entry.id !== id);
  existing.push(slot);
  existing.sort((a, b) => a.id.localeCompare(b.id));
  writeDeclaredSlotsFile(filePath, existing);
  return slot;
}

export function removeDeclaredCredentialSlot(id: string): boolean {
  const filePath = declaredCredentialSlotsPath();
  const existing = readDeclaredSlotsFile(filePath);
  const next = existing.filter((entry) => entry.id !== id);
  if (next.length === existing.length) return false;
  writeDeclaredSlotsFile(filePath, next);
  return true;
}
