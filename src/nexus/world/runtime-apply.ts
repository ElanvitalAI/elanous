// NEXUS · world runtime apply — desired 를 실제 런타임 표면에 반영 (ACTOR-DESIRED-STATE-CONTROL)
//
// FileApplier 는 구성 파일을 되읽을 뿐이라 완료선(20 탭 5분 수렴 · 루프 일시정지/재개 ·
// 조율자 모델 전환 · 원격 포함)에 닿지 않는다. RuntimeApplier 는 종류별로 이미 있는 표면을 쓴다.
//   els-tab / seat(손) — seat-model/<SEAT>.json 지시문. 손 TUI 가 다음 턴에 applySeatModelDirective 로 적용.
//   loop-agent         — paused=true → level.json off(재개 = live). model → agent.yaml voice.model 오버레이
//                        (stateRoot/loop-agents/<id>/voice-model.json · 다음 틱이 읽음).
//   remote-host        — 그 호스트 state root 의 runtime 파일. 로컬은 직접, 원격은 ssh.
// 적용 뒤 observed 는 «적용했다»가 아니라 표면을 다시 읽어 만든다. 읽기가 어긋나면 수렴이 아니다.
// 파괴(정지·일시정지)는 desired 쓰기 쪽 이유 규칙이 이미 막는다 — 여기선 그 행을 집행만 한다.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { DesiredFields, ObservedFields, WorldActor } from './types.js';
import { worldRuntimeFilePath, type WorldApplier } from './converge.js';
import { writeSeatModelDirective, type SeatModelDirective } from '../../seat/model-by-difficulty.js';
import { readLlmPackRaw } from '../../kit/resource-facts/llm-pack.js';

export interface RuntimeApplyPorts {
  /** 지금. 지시문 at · level.json at. */
  readonly now?: () => Date;
  /** 원격 호스트에 runtime JSON 을 쓴다. 기본 = ssh cat > 원자적 교체. 시험은 주입. */
  readonly writeRemote?: (host: string, actorId: string, doc: RuntimeDoc) => void;
  /** 원격 호스트의 runtime JSON 을 읽는다. 없으면 undefined. */
  readonly readRemote?: (host: string, actorId: string) => RuntimeDoc | undefined;
  /** loop-agent 레벨 표면. 기본 = <stateRoot>/loop-agents/<id>/level.json (judge-butler · guardian 과 같은 집). */
  readonly writeLoopLevel?: (actorId: string, level: 'live' | 'off', reason: string, at: string) => void;
  readonly readLoopLevel?: (actorId: string) => string | undefined;
  /** loop-agent voice.model 오버레이. 기본 = <stateRoot>/loop-agents/<id>/voice-model.json. */
  readonly writeLoopVoice?: (actorId: string, model: string, at: string) => void;
  readonly readLoopVoice?: (actorId: string) => string | undefined;
  /** 손 탭 지시문. 기본 = writeSeatModelDirective. */
  readonly writeSeatModel?: (directive: SeatModelDirective) => void;
  readonly readSeatModel?: (seat: string) => { readonly model?: string; readonly provider?: string } | undefined;
}

export interface RuntimeDoc {
  readonly actorId: string;
  readonly kind: string;
  readonly host?: string;
  readonly appliedAt: string;
  readonly desired: Readonly<Record<string, unknown>>;
}

const HAND_SEAT = /^HAND-/u;

/** desired.model 별칭 → 손 TUI 가 받는 provider/model. 표는 graphs/policies/llm/hands.yaml models (복제 금지).
 *  별칭이 없으면 provider 는 openrouter, model 은 별칭 그대로. 팩을 못 읽으면 같은 폴백. */
export function resolveHandModel(alias: string, packDir?: string): { readonly provider: string; readonly model: string } {
  const key = alias.trim().toLowerCase();
  const fallback = { provider: 'openrouter', model: alias.trim() };
  const raw = readLlmPackRaw(packDir).raw;
  const models = raw?.hands.models;
  if (!models || typeof models !== 'object' || Array.isArray(models)) return fallback;
  const row = (models as Record<string, unknown>)[key];
  if (!row || typeof row !== 'object' || Array.isArray(row)) return fallback;
  const provider = (row as { provider?: unknown }).provider;
  const model = (row as { model?: unknown }).model;
  if (typeof provider !== 'string' || typeof model !== 'string' || !provider || !model) return fallback;
  return { provider, model };
}

function shq(s: string): string {
  return `'${s.replace(/'/gu, `'"'"'`)}'`;
}

function runtimeDoc(actor: WorldActor, desired: DesiredFields, at: string): RuntimeDoc {
  const desiredDoc: Record<string, unknown> = {};
  for (const key of Object.keys(desired) as (keyof DesiredFields)[]) {
    const value = desired[key];
    if (value !== undefined) desiredDoc[key] = value;
  }
  return { actorId: actor.id, kind: actor.kind, ...(actor.host ? { host: actor.host } : {}), appliedAt: at, desired: desiredDoc };
}

function observedFromDoc(doc: RuntimeDoc | undefined, build: string): ObservedFields {
  const applied = doc?.desired ?? {};
  const text = (key: string): string | undefined => (typeof applied[key] === 'string' ? (applied[key] as string) : undefined);
  const pausedRaw = applied.paused;
  const runRaw = applied.run;
  return {
    model: text('model'),
    provider: text('provider'),
    run: runRaw === 'run' || runRaw === 'stop' ? runRaw : undefined,
    paused: pausedRaw === true ? true : pausedRaw === false ? false : undefined,
    space: text('space'),
    turnBudget: text('turnBudget'),
    policyPhase: text('policyPhase'),
    build,
  };
}

function atomicWrite(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, body);
  renameSync(`${path}.tmp`, path);
}

/** 기본 원격 쓰기 — ssh 로 그 호스트의 state root runtime 파일. 시험은 ports.writeRemote 로 대체. */
export function sshWriteRuntime(host: string, actorId: string, doc: RuntimeDoc, stateHome = '~/.elanous'): void {
  const rel = `nexus/world/runtime/${actorId}.json`;
  const body = JSON.stringify(doc);
  const cmd = `mkdir -p ${shq(`${stateHome}/nexus/world/runtime`)} && printf %s ${shq(body)} > ${shq(`${stateHome}/${rel}.tmp`)} && mv ${shq(`${stateHome}/${rel}.tmp`)} ${shq(`${stateHome}/${rel}`)}`;
  const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, cmd], { encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0) throw new Error(`remote runtime write ${host}: ${(r.stderr || r.error?.message || 'failed').slice(0, 300)}`);
}

export function sshReadRuntime(host: string, actorId: string, stateHome = '~/.elanous'): RuntimeDoc | undefined {
  const rel = `${stateHome}/nexus/world/runtime/${actorId}.json`;
  const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `cat ${shq(rel)}`], { encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0 || !r.stdout.trim()) return undefined;
  try { return JSON.parse(r.stdout) as RuntimeDoc; } catch { return undefined; }
}

export class RuntimeApplier implements WorldApplier {
  constructor(private readonly stateRoot: string, private readonly ports: RuntimeApplyPorts = {}) {}

  apply(actor: WorldActor, desired: DesiredFields): ObservedFields {
    const at = (this.ports.now ?? (() => new Date()))().toISOString();
    const build = process.env.ELANOUS_BUILD_ID ?? 'local';
    if (actor.kind === 'remote-host') return this.applyRemote(actor, desired, at, build);
    if (actor.kind === 'loop-agent') return this.applyLoop(actor, desired, at, build);
    if (actor.kind === 'els-tab' || (actor.kind === 'seat' && HAND_SEAT.test(actor.id))) return this.applyHand(actor, desired, at, build);
    if (actor.kind === 'seat') return this.applySeatVoice(actor, desired, at, build);
    return observedFromDoc(this.writeLocalRuntime(actor, desired, at), build);
  }

  private applyHand(actor: WorldActor, desired: DesiredFields, at: string, build: string): ObservedFields {
    if (desired.model) {
      const resolved = resolveHandModel(desired.model);
      const directive: SeatModelDirective = {
        seat: actor.id, cell: 'world-desired', score: 0, reasons: ['world-desired'], tier: 'easy',
        provider: desired.provider ?? resolved.provider, model: resolved.model, by: 'world-desired', at,
        note: 'nexus desired → next turn',
      };
      (this.ports.writeSeatModel ?? ((d) => writeSeatModelDirective(this.stateRoot, d)))(directive);
    }
    const doc = this.writeLocalRuntime(actor, desired, at);
    const read = this.ports.readSeatModel
      ? this.ports.readSeatModel(actor.id)
      : readSeatModelFile(this.stateRoot, actor.id);
    if (desired.model && read?.model === undefined) {
      return { ...observedFromDoc(doc, build), model: undefined };
    }
    return observedFromDoc(doc, build);
  }

  private applyLoop(actor: WorldActor, desired: DesiredFields, at: string, build: string): ObservedFields {
    if (desired.paused !== undefined) {
      const level = desired.paused ? 'off' : 'live';
      const reason = desired.paused ? 'world desired paused' : 'world desired resumed';
      (this.ports.writeLoopLevel ?? ((id, lvl, why, when) => writeLoopLevelFile(this.stateRoot, id, lvl, why, when)))(actor.id, level, reason, at);
    }
    if (desired.model) {
      (this.ports.writeLoopVoice ?? ((id, model, when) => writeLoopVoiceFile(this.stateRoot, id, model, when)))(actor.id, desired.model, at);
    }
    const doc = this.writeLocalRuntime(actor, desired, at);
    const level = (this.ports.readLoopLevel ?? ((id) => readLoopLevelFile(this.stateRoot, id)))(actor.id);
    const voice = desired.model ? (this.ports.readLoopVoice ?? ((id) => readLoopVoiceFile(this.stateRoot, id)))(actor.id) : undefined;
    const observed = observedFromDoc(doc, build);
    const paused = desired.paused === undefined ? observed.paused : level === 'off' ? true : level === 'live' ? false : undefined;
    const model = desired.model ? voice : observed.model;
    return { ...observed, ...(paused !== undefined ? { paused } : {}), ...(model !== undefined ? { model } : { model: undefined }) };
  }

  private applySeatVoice(actor: WorldActor, desired: DesiredFields, at: string, build: string): ObservedFields {
    if (desired.model) {
      (this.ports.writeLoopVoice ?? ((id, model, when) => writeLoopVoiceFile(this.stateRoot, id, model, when)))(actor.id, desired.model, at);
    }
    const doc = this.writeLocalRuntime(actor, desired, at);
    const voice = desired.model ? (this.ports.readLoopVoice ?? ((id) => readLoopVoiceFile(this.stateRoot, id)))(actor.id) : undefined;
    const observed = observedFromDoc(doc, build);
    return desired.model ? { ...observed, ...(voice !== undefined ? { model: voice } : { model: undefined }) } : observed;
  }

  private applyRemote(actor: WorldActor, desired: DesiredFields, at: string, build: string): ObservedFields {
    const doc = runtimeDoc(actor, desired, at);
    const host = actor.host;
    if (!host || host === 'local') {
      writeRuntimeFile(this.stateRoot, doc);
      return observedFromDoc(readRuntimeFile(this.stateRoot, actor.id), build);
    }
    (this.ports.writeRemote ?? ((h, id, d) => sshWriteRuntime(h, id, d)))(host, actor.id, doc);
    const back = (this.ports.readRemote ?? ((h, id) => sshReadRuntime(h, id)))(host, actor.id);
    return observedFromDoc(back, build);
  }

  private writeLocalRuntime(actor: WorldActor, desired: DesiredFields, at: string): RuntimeDoc {
    const doc = runtimeDoc(actor, desired, at);
    writeRuntimeFile(this.stateRoot, doc);
    return readRuntimeFile(this.stateRoot, actor.id) ?? doc;
  }
}

function writeRuntimeFile(stateRoot: string, doc: RuntimeDoc): void {
  atomicWrite(worldRuntimeFilePath(stateRoot, doc.actorId), JSON.stringify(doc, null, 2) + '\n');
}

function readRuntimeFile(stateRoot: string, actorId: string): RuntimeDoc | undefined {
  try { return JSON.parse(readFileSync(worldRuntimeFilePath(stateRoot, actorId), 'utf8')) as RuntimeDoc; } catch { return undefined; }
}

function readSeatModelFile(root: string, seat: string): { readonly model?: string; readonly provider?: string } | undefined {
  const path = join(root, 'seat-model', `${seat.toUpperCase().replace(/[^A-Z0-9._-]/gu, '_')}.json`);
  if (!existsSync(path)) return undefined;
  try {
    const j = JSON.parse(readFileSync(path, 'utf8')) as { model?: string; provider?: string };
    return { model: j.model, provider: j.provider };
  } catch { return undefined; }
}

function loopHome(stateRoot: string, actorId: string): string {
  return join(stateRoot, 'loop-agents', actorId.toLowerCase());
}

function writeLoopLevelFile(stateRoot: string, actorId: string, level: 'live' | 'off', reason: string, at: string): void {
  atomicWrite(join(loopHome(stateRoot, actorId), 'level.json'), JSON.stringify({ level, by: 'WORLD-DESIRED', at, reason }));
}

function readLoopLevelFile(stateRoot: string, actorId: string): string | undefined {
  try {
    const j = JSON.parse(readFileSync(join(loopHome(stateRoot, actorId), 'level.json'), 'utf8')) as { level?: string };
    return j.level;
  } catch { return undefined; }
}

function writeLoopVoiceFile(stateRoot: string, actorId: string, model: string, at: string): void {
  atomicWrite(join(loopHome(stateRoot, actorId), 'voice-model.json'), JSON.stringify({ model, by: 'WORLD-DESIRED', at }));
}

function readLoopVoiceFile(stateRoot: string, actorId: string): string | undefined {
  try {
    const j = JSON.parse(readFileSync(join(loopHome(stateRoot, actorId), 'voice-model.json'), 'utf8')) as { model?: string };
    return typeof j.model === 'string' ? j.model : undefined;
  } catch { return undefined; }
}
