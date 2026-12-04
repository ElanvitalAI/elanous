// NEXUS · world store — 행위자 desired ↔ observed 원장 (0.4.3 · ACTOR-DESIRED-STATE-CONTROL)
//
// 원장 = sqlite(WAL). 단일 쓰기 규칙(D8)은 nexus worker-registry 와 같다.
//   world_actors  행위자(eln 자리·loop agent·els 탭·원격 호스트)
//   world_desired 각 행위자가 원하는 상태 — 서명 주체(GUARDIAN/OP/KING)만(guard.ts)
//   world_observed 각 런타임이 수렴해 보고한 관측(실제 모델·상태·빌드)
//   world_events  사건 — desired/observed/diff/converged/rejected/receipt
// desired 쓰기는 원장이 guard 로 강제한다: 위조 시 'rejected' 사건만 남고 행은 그대로.

import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDesiredWriter, verifyDesiredWriter, WorldWriteRejected } from './guard.js';
import { matchesSelector, type WorldSelector } from './selector.js';
import {
  ACTOR_KINDS,
  ACTOR_ROLES,
  ACTOR_RUN_STATES,
  DESIRED_FIELDS,
  type ActorKind,
  type ActorRole,
  type DesiredFields,
  type DesiredField,
  type DesiredRow,
  type ObservedFields,
  type ObservedRow,
  type RunState,
  type WorldActor,
  type WorldDiff,
  type WorldEventRow,
  type WorldEventType,
} from './types.js';

export function worldDbPath(stateRoot: string): string {
  return join(stateRoot, 'nexus', 'world.db');
}

/** 정책 거절 — 위조 아닌 desired 정책 위반(이유 없는 정지 등). */
export class WorldPolicyRejected extends Error {
  readonly code: 'reason-required' | 'unknown-actor' | 'unknown-field';
  constructor(code: WorldPolicyRejected['code'], why: string) {
    super(`world desired policy rejected (${code}): ${why}`);
    this.name = 'WorldPolicyRejected';
    this.code = code;
  }
}

/** desired/observed 쓰기 주체. observed 는 자기 행위자(self) 또는 desired 쓰기 주체가 보고한다. */
export interface WorldWriter {
  readonly by: string;
  readonly signature?: string;
  readonly reason?: string;
}

export interface WorldStoreDeps {
  /** 시계 주입 — 시험 우주가 시간을 흘려 보낸다. */
  readonly now?: () => Date;
}

const MIGRATION_VERSION = 1;

function migrateWorld(db: Database): void {
  db.run('PRAGMA journal_mode = WAL;');
  db.run('PRAGMA foreign_keys = ON;');
  const row = db.query('PRAGMA user_version;').get() as { user_version?: number } | null;
  const version = row?.user_version ?? 0;
  if (version >= MIGRATION_VERSION) return;
  db.run(`
    CREATE TABLE IF NOT EXISTS world_actors (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('seat', 'loop-agent', 'els-tab', 'remote-host')),
      role TEXT NOT NULL CHECK (role IN ('king', 'op', 'coord', 'hand')),
      space TEXT,
      host TEXT,
      grade TEXT,
      model TEXT,
      provider TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS world_desired (
      actor_id TEXT PRIMARY KEY REFERENCES world_actors(id),
      model TEXT,
      provider TEXT,
      run TEXT CHECK (run IN ('run', 'stop')),
      paused INTEGER CHECK (paused IN (0, 1)),
      space TEXT,
      turn_budget TEXT,
      policy_phase TEXT,
      revision INTEGER NOT NULL,
      written_by TEXT NOT NULL,
      reason TEXT,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS world_observed (
      actor_id TEXT PRIMARY KEY REFERENCES world_actors(id),
      model TEXT,
      provider TEXT,
      run TEXT,
      paused INTEGER,
      build TEXT,
      space TEXT,
      turn_budget TEXT,
      policy_phase TEXT,
      reported_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS world_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT,
      type TEXT NOT NULL CHECK (type IN ('actor-upserted', 'desired', 'observed', 'diff', 'converged', 'rejected', 'receipt')),
      payload TEXT NOT NULL,
      at TEXT NOT NULL
    )
  `);
  db.run(`PRAGMA user_version = ${MIGRATION_VERSION};`);
}

/** desired 서명 원문 — CLI 와 원장이 같은 payload 로 서명·검증한다. */
export function desiredWritePayload(actorId: string, fields: DesiredFields, reason?: string): Record<string, unknown> {
  const normalized: Record<string, string | boolean | null> = {};
  for (const field of DESIRED_FIELDS) {
    const value = fields[field];
    if (value !== undefined) normalized[field] = value;
  }
  return { actorId, fields: normalized, reason: reason ?? null };
}

export function validateDesiredFields(fields: DesiredFields): void {
  for (const key of Object.keys(fields) as (keyof DesiredFields)[]) {
    if (!(DESIRED_FIELDS as readonly string[]).includes(key)) {
      throw new WorldPolicyRejected(
        'unknown-field',
        `unknown desired field "${String(key)}" (fields: ${DESIRED_FIELDS.join('|')})`,
      );
    }
    if (key === 'run' && !(ACTOR_RUN_STATES as readonly string[]).includes(fields.run as string)) {
      throw new Error(`world desired: run must be run|stop, got "${String(fields.run)}"`);
    }
    if (key === 'paused' && typeof fields.paused !== 'boolean') {
      throw new Error(`world desired: paused must be true|false, got "${String(fields.paused)}"`);
    }
  }
}

interface ActorDbRow {
  id: string;
  kind: string;
  role: string;
  space: string | null;
  host: string | null;
  grade: string | null;
  model: string | null;
  provider: string | null;
  created_at: string;
  updated_at: string;
}

interface DesiredDbRow {
  actor_id: string;
  model: string | null;
  provider: string | null;
  run: string | null;
  paused: number | null;
  space: string | null;
  turn_budget: string | null;
  policy_phase: string | null;
  revision: number;
  written_by: string;
  reason: string | null;
  updated_at: string;
}

interface ObservedDbRow {
  actor_id: string;
  model: string | null;
  provider: string | null;
  run: string | null;
  paused: number | null;
  build: string | null;
  space: string | null;
  turn_budget: string | null;
  policy_phase: string | null;
  reported_by: string;
  updated_at: string;
}

function toActor(row: ActorDbRow): WorldActor {
  return {
    id: row.id,
    kind: row.kind as ActorKind,
    role: row.role as ActorRole,
    space: row.space ?? undefined,
    host: row.host ?? undefined,
    grade: row.grade ?? undefined,
    model: row.model ?? undefined,
    provider: row.provider ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDesired(row: DesiredDbRow): DesiredRow {
  return {
    actorId: row.actor_id,
    model: row.model ?? undefined,
    provider: row.provider ?? undefined,
    run: (row.run ?? undefined) as RunState | undefined,
    paused: row.paused === null ? undefined : row.paused === 1,
    space: row.space ?? undefined,
    turnBudget: row.turn_budget ?? undefined,
    policyPhase: row.policy_phase ?? undefined,
    revision: row.revision,
    writtenBy: row.written_by,
    reason: row.reason ?? undefined,
    updatedAt: row.updated_at,
  };
}

function toObserved(row: ObservedDbRow): ObservedRow {
  return {
    actorId: row.actor_id,
    model: row.model ?? undefined,
    provider: row.provider ?? undefined,
    run: (row.run ?? undefined) as RunState | undefined,
    paused: row.paused === null ? undefined : row.paused === 1,
    build: row.build ?? undefined,
    space: row.space ?? undefined,
    turnBudget: row.turn_budget ?? undefined,
    policyPhase: row.policy_phase ?? undefined,
    reportedBy: row.reported_by,
    updatedAt: row.updated_at,
  };
}

/** desired 필드 중 관측과 대조할 표기값(서명 원문 정규화와 같은 글자). */
export function desiredFieldText(field: DesiredField, value: string | boolean | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'boolean' ? (value ? 'true' : 'false') : value;
}

export class WorldStore {
  private readonly db: Database;
  private readonly stateRoot: string;
  private readonly now: () => Date;

  constructor(stateRoot: string, deps: WorldStoreDeps = {}) {
    this.stateRoot = stateRoot;
    const dbPath = worldDbPath(stateRoot);
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.now = deps.now ?? (() => new Date());
    migrateWorld(this.db);
  }

  static fromStateRoot(stateRoot: string, deps: WorldStoreDeps = {}): WorldStore {
    return new WorldStore(stateRoot, deps);
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private appendEvent(type: WorldEventType, payload: Record<string, unknown>, actorId?: string): void {
    this.db
      .prepare('INSERT INTO world_events (actor_id, type, payload, at) VALUES (?, ?, ?, ?)')
      .run(actorId ?? null, type, JSON.stringify(payload), this.iso());
  }

  // ── actors ────────────────────────────────────────────────────────────────

  upsertActor(input: {
    readonly id: string;
    readonly kind: ActorKind;
    readonly role: ActorRole;
    readonly space?: string;
    readonly host?: string;
    readonly grade?: string;
    readonly model?: string;
    readonly provider?: string;
  }): WorldActor {
    if (!(ACTOR_KINDS as readonly string[]).includes(input.kind)) {
      throw new Error(`world actor: unknown kind "${input.kind}" (kinds: ${ACTOR_KINDS.join('|')})`);
    }
    if (!(ACTOR_ROLES as readonly string[]).includes(input.role)) {
      throw new Error(`world actor: unknown role "${input.role}" (roles: ${ACTOR_ROLES.join('|')})`);
    }
    const existing = this.getActor(input.id);
    const at = this.iso();
    if (existing) {
      this.db
        .prepare(
          `UPDATE world_actors SET kind = ?, role = ?, space = COALESCE(?, space), host = COALESCE(?, host),
             grade = COALESCE(?, grade), model = COALESCE(?, model), provider = COALESCE(?, provider),
             updated_at = ? WHERE id = ?`,
        )
        .run(input.kind, input.role, input.space ?? null, input.host ?? null, input.grade ?? null, input.model ?? null, input.provider ?? null, at, input.id);
    } else {
      this.db
        .prepare(
          `INSERT INTO world_actors (id, kind, role, space, host, grade, model, provider, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(input.id, input.kind, input.role, input.space ?? null, input.host ?? null, input.grade ?? null, input.model ?? null, input.provider ?? null, at, at);
    }
    this.appendEvent('actor-upserted', { id: input.id, kind: input.kind, role: input.role }, input.id);
    return this.getActor(input.id) as WorldActor;
  }

  getActor(actorId: string): WorldActor | undefined {
    const row = this.db.prepare('SELECT * FROM world_actors WHERE id = ?').get(actorId) as ActorDbRow | null;
    return row ? toActor(row) : undefined;
  }

  listActors(selector?: WorldSelector): readonly WorldActor[] {
    const rows = this.db.prepare('SELECT * FROM world_actors ORDER BY id').all() as unknown as ActorDbRow[];
    const actors = rows.map(toActor);
    return selector ? actors.filter((actor) => matchesSelector(actor, selector)) : actors;
  }

  // ── desired ───────────────────────────────────────────────────────────────

  getDesired(actorId: string): DesiredRow | undefined {
    const row = this.db.prepare('SELECT * FROM world_desired WHERE actor_id = ?').get(actorId) as DesiredDbRow | null;
    return row ? toDesired(row) : undefined;
  }

  listDesired(selector?: WorldSelector): readonly DesiredRow[] {
    const actors = this.listActors(selector);
    const rows: DesiredRow[] = [];
    for (const actor of actors) {
      const desired = this.getDesired(actor.id);
      if (desired) rows.push(desired);
    }
    return rows;
  }

  /** desired 쓰기 — 서명 주체만(guard). 정지(run/paused)는 이유가 필요하다(정책). */
  setDesired(actorId: string, fields: DesiredFields, writer: WorldWriter): DesiredRow {
    const actor = this.getActor(actorId);
    if (!actor) throw new WorldPolicyRejected('unknown-actor', `no world actor "${actorId}" — upsert first`);
    validateDesiredFields(fields);
    const needsReason = fields.run !== undefined || fields.paused !== undefined;
    if (needsReason && !(writer.reason && writer.reason.trim().length > 0)) {
      throw new WorldPolicyRejected('reason-required', 'desired run/paused changes need a --reason (정지·일시정지는 되돌림 비용이 있다)');
    }
    const payload = desiredWritePayload(actorId, fields, writer.reason);
    try {
      verifyDesiredWriter(this.stateRoot, { by: writer.by, signature: writer.signature ?? '' }, payload);
    } catch (error) {
      const rejected = error instanceof WorldWriteRejected;
      const code = rejected ? error.code : 'bad-signature';
      this.appendEvent(
        'rejected',
        { actorId, fields: payload.fields, by: writer.by, code, why: error instanceof Error ? error.message : String(error) },
        actorId,
      );
      throw error;
    }
    const existing = this.getDesired(actorId);
    const revision = (existing?.revision ?? 0) + 1;
    const at = this.iso();
    if (existing) {
      this.db
        .prepare(
          `UPDATE world_desired SET
             model = COALESCE(?, model), provider = COALESCE(?, provider), run = COALESCE(?, run),
             paused = COALESCE(?, paused), space = COALESCE(?, space), turn_budget = COALESCE(?, turn_budget),
             policy_phase = COALESCE(?, policy_phase), revision = ?, written_by = ?, reason = ?, updated_at = ?
           WHERE actor_id = ?`,
        )
        .run(
          fields.model ?? null,
          fields.provider ?? null,
          fields.run ?? null,
          fields.paused === undefined ? null : fields.paused ? 1 : 0,
          fields.space ?? null,
          fields.turnBudget ?? null,
          fields.policyPhase ?? null,
          revision,
          writer.by,
          writer.reason ?? null,
          at,
          actorId,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO world_desired (actor_id, model, provider, run, paused, space, turn_budget, policy_phase, revision, written_by, reason, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          actorId,
          fields.model ?? null,
          fields.provider ?? null,
          fields.run ?? null,
          fields.paused === undefined ? null : fields.paused ? 1 : 0,
          fields.space ?? null,
          fields.turnBudget ?? null,
          fields.policyPhase ?? null,
          revision,
          writer.by,
          writer.reason ?? null,
          at,
        );
    }
    this.appendEvent('desired', { fields: payload.fields, revision, by: writer.by, reason: writer.reason ?? null }, actorId);
    return this.getDesired(actorId) as DesiredRow;
  }

  // ── observed ──────────────────────────────────────────────────────────────

  getObserved(actorId: string): ObservedRow | undefined {
    const row = this.db.prepare('SELECT * FROM world_observed WHERE actor_id = ?').get(actorId) as ObservedDbRow | null;
    return row ? toObserved(row) : undefined;
  }

  /** 관측 보고 — 보고자는 자기 행위자(런타임 self) 또는 desired 쓰기 주체. 차이는 사건으로 남는다.
   *  note = 런타임이 desired 를 못 따른 이유(SEAT-MODEL-DESIRED: CLI 없음·로그인 안 됨 등) — diff/converged 사건에 같이 남는다. */
  setObserved(actorId: string, fields: ObservedFields, reporter: string, opts: { readonly note?: string } = {}): { readonly diff: WorldDiff; readonly observed: ObservedRow } {
    const actor = this.getActor(actorId);
    if (!actor) throw new WorldPolicyRejected('unknown-actor', `no world actor "${actorId}" — upsert first`);
    if (reporter !== actorId && !isDesiredWriter(reporter)) {
      throw new WorldWriteRejected('not-a-writer', reporter, `observed report for "${actorId}" must come from the actor itself or ${'GUARDIAN|OP|KING'}`);
    }
    const at = this.iso();
    const existing = this.getObserved(actorId);
    if (existing) {
      this.db
        .prepare(
          `UPDATE world_observed SET
             model = COALESCE(?, model), provider = COALESCE(?, provider), run = COALESCE(?, run),
             paused = COALESCE(?, paused), build = COALESCE(?, build), space = COALESCE(?, space),
             turn_budget = COALESCE(?, turn_budget), policy_phase = COALESCE(?, policy_phase),
             reported_by = ?, updated_at = ?
           WHERE actor_id = ?`,
        )
        .run(
          fields.model ?? null,
          fields.provider ?? null,
          fields.run ?? null,
          fields.paused === undefined ? null : fields.paused ? 1 : 0,
          fields.build ?? null,
          fields.space ?? null,
          fields.turnBudget ?? null,
          fields.policyPhase ?? null,
          reporter,
          at,
          actorId,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO world_observed (actor_id, model, provider, run, paused, build, space, turn_budget, policy_phase, reported_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          actorId,
          fields.model ?? null,
          fields.provider ?? null,
          fields.run ?? null,
          fields.paused === undefined ? null : fields.paused ? 1 : 0,
          fields.build ?? null,
          fields.space ?? null,
          fields.turnBudget ?? null,
          fields.policyPhase ?? null,
          reporter,
          at,
        );
    }
    const observed = this.getObserved(actorId) as ObservedRow;
    const diff = this.diff(actorId);
    if (diff.mismatches.length > 0) {
      this.appendEvent('diff', { mismatches: diff.mismatches, reportedBy: reporter, ...(opts.note ? { note: opts.note } : {}) }, actorId);
    } else {
      this.appendEvent(
        'converged',
        { matches: diff.matches, fields: { ...fields }, reportedBy: reporter, ...(opts.note ? { note: opts.note } : {}) },
        actorId,
      );
    }
    return { diff, observed };
  }

  /** desired ↔ observed 대조 — desired 가 정한 필드만 잰다(build 는 관측 전용). */
  diff(actorId: string): WorldDiff {
    const desired = this.getDesired(actorId);
    const observed = this.getObserved(actorId);
    const matches: string[] = [];
    const mismatches: { field: DesiredField | 'build'; desired: string; observed: string }[] = [];
    if (!desired) return { actorId, matches, mismatches };
    for (const field of DESIRED_FIELDS) {
      const wanted = desiredFieldText(field, desired[field]);
      if (wanted === undefined) continue;
      const actualRaw = observed ? (observed[field as keyof ObservedRow] as string | boolean | undefined) : undefined;
      const actual = desiredFieldText(field, actualRaw as string | boolean | undefined);
      if (actual === wanted) matches.push(field);
      else mismatches.push({ field, desired: wanted, observed: actual ?? '(none)' });
    }
    return { actorId, matches, mismatches };
  }

  // ── events ───────────────────────────────────────────────────────────────

  /** 영수(receipt) 사건 기록 — converge 영수를 감사에 남긴다. */
  recordReceipt(payload: Record<string, unknown>): void {
    this.appendEvent('receipt', payload);
  }

  events(opts: { readonly actorId?: string; readonly sinceSeq?: number; readonly limit?: number } = {}): readonly WorldEventRow[] {
    const limit = Math.max(1, Math.min(opts.limit ?? 200, 1000));
    const rows = this.db
      .prepare(
        `SELECT * FROM world_events WHERE (? IS NULL OR actor_id = ?) AND (? IS NULL OR seq > ?)
         ORDER BY seq DESC LIMIT ?`,
      )
      .all(opts.actorId ?? null, opts.actorId ?? null, opts.sinceSeq ?? null, opts.sinceSeq ?? null, limit) as unknown as {
      seq: number;
      actor_id: string | null;
      type: string;
      payload: string;
      at: string;
    }[];
    return rows.map((row) => ({
      seq: row.seq,
      actorId: row.actor_id ?? undefined,
      type: row.type as WorldEventType,
      payload: row.payload,
      at: row.at,
    }));
  }

  close(): void {
    this.db.close();
  }
}