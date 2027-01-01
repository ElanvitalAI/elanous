// What a sentence from a guest's screen may start: the graphs the owner offered by name in device-door/can-do.json («graphs»), and of these only
// the ones that do nothing but ask the AI, ask the host, and keep what they made. No list, or one that cannot be relied on, offers nothing.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { guestsOrUnknown, notYet, offeredGraphs, readCanDo } from '../device-door/can-do.js';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { installedGraphs, type ExecPlanItem, type InstalledGraph, type judgeExecPlan } from './planner.js';
import type { ExecRequest } from './store.js';

/** A device spoke while guests are here, or while nobody can say whether they are: also when the file is gone in the middle of a guest day. */
export const saidByGuest = (root: string, from: ExecRequest['from']): boolean => from === 'device' && guestsOrUnknown(root) !== 'none';

/** Steps of our own code that only keep or write what a guest made here. */
const KEEPS: readonly string[] = ['guest-book-keep', 'guest-drawing-keep', 'guest-toast-write', 'guest-posters-write', 'guest-translation-keep', 'guest-words-check'].map((name) => `handler:${name}`);
const TOP = ['apiVersion', 'graph', 'graph_id', 'version', 'cap', 'loop', 'entry', 'entry_node', 'terminal', 'terminal_nodes', 'nodes', 'edges'];
const NODE = ['id', 'node_id', 'type', 'kind', 'recipe', 'max_visits'], EDGE = ['from', 'to', 'on', 'map'];
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (v: unknown, keys: readonly string[]): v is Record<string, unknown> => isMap(v) && Object.keys(v).every((key) => keys.includes(key));

/** Looks at the file, not at its name or its words. Whatever is not known here (a command, a tool, a call of another graph, a secret) is no graph for guests. */
export function onlyAsksAndKeeps(path: string): boolean {
  try {
    const doc: unknown = readGraphFile(path), beside = join(dirname(path), 'recipes.yaml'), recipes: unknown = existsSync(beside) ? parse(readFileSync(beside, 'utf8')) : {};
    if (!only(doc, TOP) || !isMap(recipes) || !Array.isArray(doc.nodes) || !doc.nodes.length || !Array.isArray(doc.edges) || !doc.edges.every((edge) => only(edge, EDGE))) return false;
    const recipe = (word: string, kind: string): Record<string, unknown> | undefined => {
      const name = word.startsWith(kind) ? word.slice(kind.length) : '', found = name && Object.hasOwn(recipes, name) ? recipes[name] : undefined;
      return isMap(found) ? found : undefined;
    };
    return doc.nodes.every((node: unknown) => {
      if (!only(node, NODE) || (node.type !== undefined && node.kind !== undefined)) return false;
      const kind = node.type ?? node.kind, word = node.recipe === undefined ? 'none' : node.recipe;
      if (typeof word !== 'string') return false;
      if (kind === 'gate') return word === 'none' || KEEPS.includes(word);
      if (kind === 'prompt') { const asks = recipe(word, 'prompt:'); return only(asks, ['prompt', 'output']) && typeof asks.prompt === 'string' && !asks.prompt.includes('$ARTIFACTS_DIR'); } // no other road to a model, no path of this computer
      return kind === 'hitl' && only(recipe(word, 'approval:'), ['approval', 'irreversible']); // a yes with a command behind it is a command
    });
  } catch { return false; }
}

/** The graphs a guest may start now. */
export function guestGraphs(root: string, installed: readonly InstalledGraph[]): InstalledGraph[] {
  const offered = offeredGraphs(root), graphs = installed.filter((graph) => offered.includes(graph.id) && onlyAsksAndKeeps(graph.path));
  debug.log('exec-requests', 'guest-graphs', { offered, given: graphs.map((graph) => graph.id) });
  return graphs;
}

export interface GuestOffer { readonly id: string; readonly title: string; /** On the owner's list. */ readonly on: boolean; /** Only asks and keeps. On the list without this, it is still not started for a guest. */ readonly fits: boolean }
/** What the owner may choose from, and everything that stands on the list, also what is missing here or is no graph for guests. */
export async function guestOffers(root: string, installed: () => Promise<readonly InstalledGraph[]> = installedGraphs): Promise<GuestOffer[]> {
  const offered = offeredGraphs(root), all = (await installed()).map(({ id, title, path }) => ({ id, title, on: offered.includes(id), fits: onlyAsksAndKeeps(path) })).filter((graph) => graph.on || graph.fits);
  return [...all, ...offered.filter((id) => !all.some((graph) => graph.id === id)).map((id) => ({ id, title: id, on: true, fits: false }))];
}
/** For the person who turned guests on in a terminal. */
export async function guestOfferLines(root: string, installed?: () => Promise<readonly InstalledGraph[]>): Promise<string> {
  const on = (await guestOffers(root, installed)).filter((graph) => graph.on), names = (fits: boolean): string => on.filter((graph) => graph.fits === fits).map((graph) => `${graph.title} (${graph.id})`).join(', ');
  return [names(true) ? `A guest's sentence can start: ${names(true)}.` : "A guest's sentence can start nothing.",
    ...(names(false) ? [`On the list, but never started for a guest, because it is not installed here or does more than ask and keep: ${names(false)}.`] : [])].join('\n');
}

export const NOTHING_OFFERED = '지금은 화면이 해 드릴 수 있는 일이 없어요. 옆에 있는 분께 말씀해 주세요. Please ask one of the hosts.';

/** With nothing offered there is nothing to plan: no AI is asked, and the kind line comes at once. */
export const nothingToPlan: typeof judgeExecPlan = async (text, _graphs, seats) => { const none = ''; return [{ seat: seats[0], title: text.slice(0, 80), graphId: none, inputs: {} }]; };

/** The plan as far as a guest may have it. Whatever wrote it, a part with another graph becomes a kind line; the rest gets the words that were said and
 *  the owner's words about today, no file, no folder, and nothing another step has written. */
export function guestPlan(plans: readonly ExecPlanItem[], graphs: readonly InstalledGraph[], text: string, root: string): ExecPlanItem[] {
  const why = graphs.length ? notYet(text, readCanDo(root)) : NOTHING_OFFERED, given = new Set(graphs.map((graph) => graph.id)), none = '';
  return plans.map(({ after: _after, ...plan }) => {
    if (plan.said !== undefined) return plan; // words of this house, no graph
    if (plan.reason || !given.has(plan.graphId)) return { ...plan, graphId: none, inputs: {}, reason: why };
    const { occasion } = plan.inputs; // never the planner's way of putting it: what a graph reads as the guest's words is what the guest said
    return { ...plan, inputs: { ask: text, ...(typeof occasion === 'string' ? { occasion } : {}) } };
  });
}
