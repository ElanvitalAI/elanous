// DESKTOP-ELAN-STAGE — graphs/policies/elan-stage.yaml, parsed and checked, joined with the Work board's node kind table
// (graphs/policies/work-canvas.yaml board.kinds · board.toolKind) so a tile's kind badge and a board card's agree.
// Served to the page by GET /v1/work/stage-policy; a malformed file throws here (no fallback numbers in code).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { EFFECT_KINDS, type StagePolicy } from './elan-stage.js';
import type { WorkCanvasPolicy } from './work-policy.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ELAN_STAGE_POLICY_PATH = resolve(repoRoot, 'graphs', 'policies', 'elan-stage.yaml');

const EFFECT_DURATIONS = ['bloom', 'join', 'pulse', 'fly', 'ripple', 'beam', 'divide', 'checks', 'flash', 'shelf', 'autopsy', 'collapse', 'decision', 'shake', 'handoff', 'question', 'answer', 'reject', 'wait', 'signal'] as const;
const COLORS = ['fail', 'ask', 'ok', 'doctor', 'down', 'captainGlow', 'fallback'] as const;

const fail = (where: string, what: string): never => { throw new Error(`elan-stage policy: ${where} ${what}`); };
const map = (v: unknown, where: string): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(where, 'must be a map');
const posInt = (o: Record<string, unknown>, key: string, where: string): number => {
  const v = o[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fail(`${where}.${key}`, 'must be a positive integer');
};
const posNum = (o: Record<string, unknown>, key: string, where: string): number => {
  const v = o[key];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fail(`${where}.${key}`, 'must be a positive number');
};
const unit = (o: Record<string, unknown>, key: string, where: string): number => {
  const v = posNum(o, key, where);
  return v <= 1 ? v : fail(`${where}.${key}`, 'must be at most 1');
};
const wordMap = (v: unknown, where: string): Record<string, string> => {
  const o = map(v, where);
  for (const [k, w] of Object.entries(o)) if (typeof w !== 'string' || !w) fail(`${where}.${k}`, 'must be a word');
  return o as Record<string, string>;
};
const hex = (o: Record<string, unknown>, key: string, where: string): string => {
  const v = o[key];
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fail(`${where}.${key}`, 'must be #rrggbb');
};

export function parseElanStagePolicy(text: string, work: Pick<WorkCanvasPolicy, 'board'>): StagePolicy {
  const doc = map(parseYaml(text), 'file');
  if (doc.version !== 1) fail('version', 'must be 1');
  const t = map(doc.tiles, 'tiles');
  const p = map(t.progress, 'tiles.progress');
  const b = map(doc.bodies, 'bodies');
  const e = map(doc.effects, 'effects');
  const pulse = map(e.pulse, 'effects.pulse');
  const d = map(e.durationsMs, 'effects.durationsMs');
  const c = map(doc.colors, 'colors');
  const feed = map(doc.feed, 'feed');
  const link = map(doc.link, 'link');
  const embedQuery = wordMap(link.embedQuery, 'link.embedQuery');
  if (Object.keys(embedQuery).length === 0) fail('link.embedQuery', 'must not be empty');
  const sideWidthPct = posInt(link, 'sideWidthPct', 'link');
  if (sideWidthPct >= 100) fail('link.sideWidthPct', 'must be below 100');
  const labels = wordMap(b.labels, 'bodies.labels');
  const fromRoute = wordMap(b.fromRoute, 'bodies.fromRoute');
  for (const [k, body] of Object.entries(fromRoute)) if (!labels[body]) fail(`bodies.fromRoute.${k}`, `names no body in bodies.labels (${body})`);
  const captain = typeof b.captain === 'string' && labels[b.captain] ? b.captain : fail('bodies.captain', 'must name a body in bodies.labels');
  const start = unit(p, 'start', 'tiles.progress');
  const cap = unit(p, 'cap', 'tiles.progress');
  if (start > cap) fail('tiles.progress', 'start must not pass cap');
  const g = map(doc.grammar, 'grammar');
  const gk = map(g.kinds, 'grammar.kinds');
  for (const k of Object.keys(gk)) if (!(EFFECT_KINDS as readonly string[]).includes(k)) fail(`grammar.kinds.${k}`, 'is not an effect kind');
  const kinds = Object.fromEntries(EFFECT_KINDS.map((k) => [k, typeof gk[k] === 'boolean' ? gk[k] : fail(`grammar.kinds.${k}`, 'must be true or false')])) as StagePolicy['grammar']['kinds'];
  const petals = map(g.petals, 'grammar.petals');
  const ix = map(g.interactions, 'grammar.interactions');
  const words = (key: string): string[] => {
    const v = ix[key];
    return Array.isArray(v) && v.length && v.every((w) => typeof w === 'string' && w) ? [...v as string[]] : fail(`grammar.interactions.${key}`, 'must be a non-empty list of words');
  };
  const questionKinds = words('questionKinds');
  const answerKinds = words('answerKinds');
  const waitKinds = words('waitKinds');
  const dup = [...questionKinds, ...answerKinds, ...waitKinds].find((w, i, all) => all.indexOf(w) !== i);
  if (dup) fail('grammar.interactions', `names the signal kind «${dup}» twice`);
  const minSize = posNum(pulse, 'minSize', 'effects.pulse');
  const maxSize = posNum(pulse, 'maxSize', 'effects.pulse');
  if (minSize > maxSize) fail('effects.pulse', 'minSize must not pass maxSize');
  return {
    tiles: {
      membersMax: posInt(t, 'membersMax', 'tiles'),
      focusKeys: posInt(t, 'focusKeys', 'tiles'),
      lastLineMax: posInt(t, 'lastLineMax', 'tiles'),
      tickerMax: posInt(t, 'tickerMax', 'tiles'),
      progress: { start, step: unit(p, 'step', 'tiles.progress'), cap },
    },
    bodies: { labels, fromRoute, captain },
    effects: {
      burstPerSecond: posInt(e, 'burstPerSecond', 'effects'),
      keep: posInt(e, 'keep', 'effects'),
      staggerMs: posInt(e, 'staggerMs', 'effects'),
      rippleRings: posInt(e, 'rippleRings', 'effects'),
      pulse: { base: posNum(pulse, 'base', 'effects.pulse'), perLog2: posNum(pulse, 'perLog2', 'effects.pulse'), minSize, maxSize },
      durationsMs: Object.fromEntries(EFFECT_DURATIONS.map((k) => [k, posInt(d, k, 'effects.durationsMs')])),
    },
    feed: { retryMs: posInt(feed, 'retryMs', 'feed') },
    link: { sideMinWidthPx: posInt(link, 'sideMinWidthPx', 'link'), sideWidthPct, flashMs: posInt(link, 'flashMs', 'link'), embedQuery },
    colors: Object.fromEntries(COLORS.map((k) => [k, hex(c, k, 'colors')])) as StagePolicy['colors'],
    nodeKinds: { kinds: [...work.board.kinds], toolKind: { ...work.board.toolKind } },
    grammar: {
      kinds,
      petals: { fromScale: unit(petals, 'fromScale', 'grammar.petals'), staggerMs: posInt(petals, 'staggerMs', 'grammar.petals') },
      foldBack: { toScale: unit(map(g.foldBack, 'grammar.foldBack'), 'toScale', 'grammar.foldBack') },
      shake: { px: posNum(map(g.shake, 'grammar.shake'), 'px', 'grammar.shake') },
      assignChipsMax: posInt(g, 'assignChipsMax', 'grammar'),
      decisionLabelMax: posInt(g, 'decisionLabelMax', 'grammar'),
      summaryChipsMax: posInt(g, 'summaryChipsMax', 'grammar'),
      interactions: {
        timelineMax: posInt(ix, 'timelineMax', 'grammar.interactions'),
        wiresMax: posInt(ix, 'wiresMax', 'grammar.interactions'),
        labelMax: posInt(ix, 'labelMax', 'grammar.interactions'),
        questionKinds, answerKinds, waitKinds,
      },
    },
  };
}

let cached: StagePolicy | null = null;
export function elanStagePolicy(work: Pick<WorkCanvasPolicy, 'board'>): StagePolicy {
  cached ??= parseElanStagePolicy(readFileSync(ELAN_STAGE_POLICY_PATH, 'utf8'), work);
  return cached;
}
