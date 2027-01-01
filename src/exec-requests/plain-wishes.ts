// A sentence plain enough that nobody has to plan it: the graph that does it is known at once, or even the answer. Each wish is a file of its own,
// named by one line in plain-wishes-list.ts; the planner asks them in the order of `rank` and takes the first that knows the sentence.
import { debug } from '../debug/log.js';
import type { ExecRequest } from './store.js';
import * as listed from './plain-wishes-list.js';

/** What a wish may know beside the sentence. */
export interface WishAt { /** Where it was said; absent: not known. */ readonly from?: ExecRequest['from']; /** The state folder. */ readonly root?: string }
interface Known { /** Lower is asked first. */ readonly rank: number; readonly title: string; readonly seat: string }
/** Done by a graph. */
export interface GraphWish extends Known { readonly graphId: string; wish(text: string, at: WishAt): boolean; /** What the graph gets beside `ask`, the sentence itself. */ inputs?(text: string, at: WishAt): Record<string, unknown> }
/** Answered on the spot with words that somebody of this house wrote. No model and no graph. */
export interface AnswerWish extends Known { answer(text: string, at: WishAt): string | null | undefined }
export type PlainWish = GraphWish | AnswerWish;
export type Plain = { readonly wish: GraphWish; readonly inputs: Record<string, unknown> } | { readonly wish: AnswerWish; readonly said: string };

const inOrder = (made: Readonly<Record<string, PlainWish>>): PlainWish[] => Object.values(made).sort((a, b) => a.rank - b.rank);
/** `has`: is this graph installed here? A wish whose graph is missing is passed over, and one that breaks costs only itself. */
export function plainWish(text: string, at: WishAt, has: (graphId: string) => boolean, made: Readonly<Record<string, PlainWish>> = listed): Plain | null {
  for (const wish of inOrder(made)) try {
    if ('answer' in wish) { const said = wish.answer(text, at)?.trim(); if (said) return { wish, said }; } else if (has(wish.graphId) && wish.wish(text, at)) return { wish, inputs: { ...wish.inputs?.(text, at), ask: text } };
  } catch (error) { debug.log('exec-requests', 'plain-wish-failed', { title: wish.title, error: error instanceof Error ? error.name : 'unknown' }); }
  return null;
}
/** These graphs always get the guest's own words, also when the planner chose them. */
export const takesOwnWords = (graphId: string): boolean => Object.values<PlainWish>(listed).some((wish) => 'graphId' in wish && wish.graphId === graphId);
