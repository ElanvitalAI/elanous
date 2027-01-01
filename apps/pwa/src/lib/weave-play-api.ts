// WEAVE-PLAY-CANVAS (0.4.13 · 내부 문서 `WEAVE-PLAY`) — the canvas side of the Play door. Pure client: the NexusClient
// is injected (tests hand a fake), every failure comes back as a value — the panel never sees a throw.
//
// S: the weave canvas could only «데모 실행» a saved graph on the real runner; nobody could try a draft in the sim universe.
// C: the daemon's Play door (src/nexus/api/weave-play-wire.ts · WEAVE_PLAY_ROUTES) answers PlayResponse / PlayAssumptionsDoc.
// Q: one place that turns «door missing · 403 · 422 · offline» into words the toolbar can show?
// A: play · getPlay · getAssumptions · putAssumptions below — same shape as graph-run-api.ts.
import { NexusApiError, type NexusClient } from '@/nexus/client';
import type { PlayAbRequest, PlayAbResponse, PlayAssumptionsDoc, PlayRequest, PlayResponse } from '../../../../src/nexus/api/weave-play-wire';
import { parseWeavePlayOutputPolicy, type WeavePlayOutputPolicy } from '../components/editor/weave-play-model';
import weavePlayPolicyPack from '../../../../graphs/policies/weave-play.yaml';

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

// WEAVE-PLAY-OUTPUT-TERMINAL — the output widget's numbers come from the same policy the door reads (no literal here).
// webpack hands the YAML over as text (next.config.ts asset/source) · bun test hands the parsed document; both parse.

export const WEAVE_PLAY_OUTPUT_POLICY: WeavePlayOutputPolicy = parseWeavePlayOutputPolicy(weavePlayPolicyPack);

export type WeavePlayClient = Partial<Pick<NexusClient, 'playWeave' | 'compareWeavePlayAb' | 'getWeavePlay' | 'getWeavePlayAssumptions' | 'putWeavePlayAssumptions' | 'getGraphRunFeed' | 'getGraphRunFeedRun'>>;

export async function compareWeavePlayAb(client: WeavePlayClient, graphId: string, body: PlayAbRequest): Promise<PlayAbResponse> {
  if (!client.compareWeavePlayAb) return { ok: false, error: 'A/B comparison is unavailable' };
  try {
    const value = await client.compareWeavePlayAb(graphId, body);
    if (!value || value.ok !== true || value.receipt?.schema !== 'simkit-ab@1' || !record(value.receipt.axes) ||
      !record(value.receipt.axes.a) || !record(value.receipt.axes.b) || !record(value.receipt.axes.input) || !Array.isArray(value.receipt.axes.bNewFailures) ||
      !record(value.receipt.decision) || typeof value.receipt.decision.rationale !== 'string' ||
      value.receipt.decision.choice !== value.receipt.verdict || !['b-better', 'a-better', 'tie', 'b-regressed'].includes(value.receipt.verdict))
      return { ok: false, error: value && value.ok === false ? value.error : 'Invalid A/B receipt' };
    return value;
  } catch (error) { return refusal(error); }
}

/** The built-in set a graph without a stored `.play.yaml` plays with (the door answers the same). */
export const DEFAULT_SET_NAME = '기본';

export const PLAY_DOOR_MISSING = '이 데몬에는 플레이(Play) 문이 없습니다 — 데몬을 업데이트하세요';

function refusal(error: unknown): { ok: false; error: string; lines?: string[] } {
  if (!(error instanceof NexusApiError)) return { ok: false, error: '데몬에 닿지 못했습니다' };
  if (error.status === 404) return { ok: false, error: PLAY_DOOR_MISSING };
  if (error.status === 403) return { ok: false, error: '운영자만 플레이할 수 있습니다' };
  const body: unknown = error.body;
  const lines = record(body) && Array.isArray(body.lines) ? body.lines.filter((line): line is string => typeof line === 'string') : undefined;
  const message = record(body) && typeof body.error === 'string' ? body.error : record(body) && typeof body.reason === 'string' ? body.reason : `HTTP ${error.status}`;
  return { ok: false, error: message, ...(lines && lines.length ? { lines } : {}) };
}

function responseOf(value: unknown): PlayResponse {
  if (!record(value)) return { ok: false, error: '플레이 응답을 읽지 못했습니다' };
  if (value.ok === false) {
    return { ok: false, error: typeof value.error === 'string' ? value.error : '플레이가 거절되었습니다',
      ...(Array.isArray(value.lines) ? { lines: value.lines.filter((line): line is string => typeof line === 'string') } : {}) };
  }
  const play = value.play;
  if (value.ok !== true || !record(play) || typeof play.playId !== 'string' || !Array.isArray(play.steps) || typeof play.status !== 'string') {
    return { ok: false, error: '플레이 응답을 읽지 못했습니다' };
  }
  return value as unknown as PlayResponse;
}

/** POST /v1/graphs/<id>/play — a 4xx whose body is a PlayResponse (`ok:false · lines`) is passed through as is. */
export async function playWeave(client: WeavePlayClient, graphId: string, body: PlayRequest): Promise<PlayResponse> {
  if (!client.playWeave) return { ok: false, error: PLAY_DOOR_MISSING };
  try { return responseOf(await client.playWeave(graphId, body)); } catch (error) {
    if (error instanceof NexusApiError && record(error.body) && error.body.ok === false) return responseOf(error.body);
    return refusal(error);
  }
}

/** GET /v1/graphs/<id>/play/<playId> — a past Play (edge row click · partial-play source). */
export async function getWeavePlay(client: WeavePlayClient, graphId: string, playId: string): Promise<PlayResponse> {
  if (!client.getWeavePlay) return { ok: false, error: PLAY_DOOR_MISSING };
  try { return responseOf(await client.getWeavePlay(graphId, playId)); } catch (error) { return refusal(error); }
}

/** The doc a graph plays with when nothing is stored (the door answers the same). */
export function emptyAssumptions(graphId: string): PlayAssumptionsDoc {
  return { apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: graphId, default: DEFAULT_SET_NAME, sets: [{ name: DEFAULT_SET_NAME }] };
}

export type AssumptionsRead = { ok: true; doc: PlayAssumptionsDoc } | { ok: false; error: string; doc: PlayAssumptionsDoc };

/** GET …/play/assumptions — on any failure the built-in «기본» set still lets the user Play (and the reason is shown). */
export async function getWeavePlayAssumptions(client: WeavePlayClient, graphId: string): Promise<AssumptionsRead> {
  if (!client.getWeavePlayAssumptions) return { ok: false, error: PLAY_DOOR_MISSING, doc: emptyAssumptions(graphId) };
  try {
    const doc = await client.getWeavePlayAssumptions(graphId);
    if (!record(doc) || !Array.isArray(doc.sets) || doc.sets.length === 0) return { ok: true, doc: emptyAssumptions(graphId) };
    return { ok: true, doc };
  } catch (error) {
    return { ok: false, error: refusal(error).error, doc: emptyAssumptions(graphId) };
  }
}

/** PUT …/play/assumptions — the server validates; a refusal comes back as words. */
export async function putWeavePlayAssumptions(client: WeavePlayClient, graphId: string, doc: PlayAssumptionsDoc): Promise<{ ok: true } | { ok: false; error: string; lines?: string[] }> {
  if (!client.putWeavePlayAssumptions) return { ok: false, error: PLAY_DOOR_MISSING };
  try { await client.putWeavePlayAssumptions(graphId, doc); return { ok: true }; } catch (error) { return refusal(error); }
}
