// PHONE-ACTIONS-ONE-LIST — `/v1/actions` (the names of what a button may do) and `/v1/actions/run` (one press). The caller has checked that it is the owner.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ACTION_GRAPH, createActionAsks, type ActionAsks } from '../../actions/asked.js';
import { actionFolders, listActions } from '../../actions/list.js';
import { executeOwnCall, lastOwnCallRecords, saveOwnCall, type NewOwnCall, type DirectOwnCall, type OwnCallResult } from '../../actions/own-calls.js';
import { getSecretAsync } from '../config/secrets/index.js';
import { listOwnScripts } from '../../actions/own-run.js';
import { runAction, type ActionHands, type Lang } from '../../actions/run.js';
import { noticeDoor } from '../../notices/notice-door.js';
import { jsonResponse } from './json-response.js';
import { ACTIONS_PATH } from './rest-route-paths.js';

const BODY_MAX = 65_536; // not-policy: one press with its text
export interface ActionsPlace { /** Where graph runs are kept and answered. */ readonly root: string; readonly work: (sentence: string, data?: string) => string; readonly ownCall?: (approved: DirectOwnCall, current: DirectOwnCall) => Promise<OwnCallResult> }

let here: { readonly root: string; readonly asks: ActionAsks } | undefined;
function asksHere({ root, work, ownCall }: ActionsPlace): ActionAsks {
  if (here && here.root !== root) endActions();
  const execute = ownCall ?? ((approved: DirectOwnCall, current: DirectOwnCall) => executeOwnCall(approved, current, { readSecret: getSecretAsync }));
  return (here ??= { root, asks: createActionAsks({ root, work, ownCall: execute }) }).asks;
}
/** Lets go of this computer's questions: a scene changes the folder they lie in. */
export function endActions(): void { here?.asks.stop(); here = undefined; }
/** After a start of the computer: a question that waited goes on. */
export function wakeActions(place: ActionsPlace): void { if (existsSync(join(place.root, 'graph-runs', ACTION_GRAPH))) asksHere(place).wake(); }

export async function runSaidAction(text: string, place: ActionsPlace, hands: Pick<ActionHands, 'inside' | 'runs'>) {
  const { saidAction } = await import('../../actions/said.js');
  return saidAction(text, { ...hands, waits: () => noticeDoor().waiting(), asks: asksHere(place) });
}

export async function handleActions(req: Request, place: ActionsPlace, hands: Pick<ActionHands, 'inside' | 'runs'>): Promise<Response> {
  const list = new URL(req.url).pathname === ACTIONS_PATH;
  if (list && req.method === 'POST') {
    if (Number(req.headers.get('content-length') ?? 0) > BODY_MAX) return jsonResponse({ error: 'too-long' }, 413);
    const text = await req.text();
    if (Buffer.byteLength(text) > BODY_MAX) return jsonResponse({ error: 'too-long' }, 413);
    try {
      const id = await saveOwnCall(JSON.parse(text) as NewOwnCall, actionFolders().mine);
      return jsonResponse({ id }, 201);
    } catch { return jsonResponse({ error: 'invalid-action' }, 400); }
  }
  if (req.method !== (list ? 'GET' : 'POST')) return jsonResponse({ error: 'method-not-allowed' }, 405);
  if (list) {
    const { actions, broken } = listActions(), known = new Set(actions.map((one) => one.id));
    const records = lastOwnCallRecords(place.root);
    return jsonResponse({ actions: [...actions.map((one) => { const lastCall = records.get(one.id); return lastCall ? { ...one, lastCall } : one; }), ...listOwnScripts().filter((one) => !known.has(one.id))], broken });
  }
  if (Number(req.headers.get('content-length') ?? 0) > BODY_MAX) return jsonResponse({ error: 'too-long' }, 413);
  const raw = await req.text().catch(() => null);
  if (raw !== null && Buffer.byteLength(raw, 'utf8') > BODY_MAX) return jsonResponse({ error: 'too-long' }, 413);
  const lang: Lang = /^\s*en\b/i.test(req.headers.get('accept-language') ?? '') ? 'en' : 'ko';
  let parsed: unknown = null;
  if (raw !== null) {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  }
  const { status, body } = await runAction(parsed, { ...hands, waits: () => noticeDoor().waiting(), asks: asksHere(place) }, { lang });
  return jsonResponse(body, status);
}
