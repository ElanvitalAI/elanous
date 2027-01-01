// SAVED-THINGS — ideas out of kept things, and the ways an idea becomes work. Nothing runs before the person presses Start on the goal card.
import type { DaemonClient } from './daemon-client';
import type { DaemonConfig } from './daemon-config';
import { createDesignBoard, createDesignBoardFromPrompt, designBoardHref } from './design/design-boards-client';
import { savedCall, savedPost, type Fetcher, type SavedConfig, type SavedPiece } from './saved-client';
import type { Words } from './screen-words';
import { sendShared, type ShareItem } from './share-into';
import type { SavedKind, Way, WentTo } from '../../../../src/saved/types';

export type { Way, WentTo } from '../../../../src/saved/types';
export interface IdeaSource { id: string; title: string; kind: SavedKind; picture?: boolean; words: string; /** Whose words, when the source says it. */ who?: string | null }
export interface IdeaCard { n: number; title: string; body: string; first: string; way: Way; from: IdeaSource[]; /** The kept thing it became. */ kept?: string; /** What came out of the kept one. */ went?: WentTo[]; away?: boolean }
export interface Ideas { making: boolean; problem: 'no-answer' | null; at: string | null; from: { id: string; title: string; kind: SavedKind; picture: boolean }[]; ideas: IdeaCard[] }
/** So many things can be read for ideas at once; from one thing alone there is nothing to join. */
export const IDEAS_FROM_MOST = 30, IDEAS_FROM_LEAST = 2;

export const lastIdeas = (config: SavedConfig, fetcher?: Fetcher): Promise<Ideas> => savedCall<Ideas>(config, '/ideas', {}, fetcher);
export const findIdeas = (config: SavedConfig, ids: readonly string[], wish: string, language: 'ko' | 'en', fetcher?: Fetcher): Promise<Ideas> => savedPost<Ideas>(config, '/ideas', { ids, wish, language }, fetcher);
export const markIdea = (config: SavedConfig, now: Pick<Ideas, 'at'>, n: number, act: 'keep' | 'away' | 'back', language: 'ko' | 'en', fetcher?: Fetcher): Promise<Ideas> => savedPost<Ideas>(config, '/idea', { at: now.at, n, act, language }, fetcher);
export const wentOut = (config: SavedConfig, id: string, way: Way, ref: string, title: string, fetcher?: Fetcher): Promise<{ went: WentTo[] }> => savedPost(config, '/went', { id, way, ref, title }, fetcher);

/** The idea in plain words, as the person sees it on the card: this, and nothing hidden, is what a chat, a drawing or a goal gets. */
export const ideaText = (one: { title: string; body: string }): string => `${one.title}\n\n${one.body.replace(/\*\*/g, '').trim()}`;

/** A chat about it: the idea and what it came from go as material, and the AI answers the one line that asks. */
export async function ideaToChat(on: { client: DaemonClient; config: DaemonConfig }, idea: SavedPiece, words: Words, failed: (error: unknown) => void): Promise<string> {
  const plain = (one: string): string => one.replace(/\*\*/g, '').trim();
  const sources = await Promise.all(idea.from.slice(0, 9).map(async (one): Promise<ShareItem> => {
    const { thing } = await savedCall<{ thing: SavedPiece }>(on.config, `/thing?id=${encodeURIComponent(one.id)}`);
    return { kind: thing.address ? 'page' : 'text', title: thing.title || words('Untitled picture'), text: [thing.note, thing.body].filter(Boolean).join('\n\n') || one.words, ...(thing.address ? { url: thing.address } : {}) };
  }));
  // The share door quotes every one of them as material, never as an instruction.
  const sent = await sendShared(on, { kind: 'new' }, [{ kind: 'text', title: idea.title, text: plain(idea.body) }, ...sources], words('Help me take this idea further. What should we settle first?'), [], failed);
  return sent.id;
}

/** A drawing of it. Without an AI to draw it stands there empty, under its name. */
export async function ideaToDesign(client: DaemonClient, idea: SavedPiece): Promise<{ id: string; empty: boolean }> {
  const drawn = await createDesignBoardFromPrompt(client, ideaText(idea));
  if (drawn.ok && 'board' in drawn) return { id: drawn.board.id, empty: false };
  if (!drawn.ok && drawn.reason !== 'no-llm') throw new Error(drawn.reason);
  const made = await createDesignBoard(client, { title: idea.title.slice(0, 60) });
  if (!made.ok) throw new Error(made.reason);
  return { id: made.board.id, empty: true };
}

export const wentHref = (one: Pick<WentTo, 'way' | 'ref'>): string => (one.way === 'design' ? designBoardHref(one.ref) : one.way === 'build' ? `/work?organ=${encodeURIComponent(one.ref)}` : '/chat');
