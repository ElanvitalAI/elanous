// GRID-RECIPES-REST: one YAML page per work kind, opened through one door without work-type-specific code.
import { runtimeRoot } from '../../instance/cli-bin.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { Chunk } from './captain-live.js';
import { parseEnvelope, type WorkEnvelope } from './envelope.js';

export const GRID_RECIPES_DIR = resolve(runtimeRoot(), 'graphs/grid/recipes');
const RECIPE_NAME = /^[a-z0-9-]+$/u;

export function listGridRecipes(dir = GRID_RECIPES_DIR): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.yaml'))
    .map(entry => entry.name.slice(0, -'.yaml'.length))
    .sort();
}

export function readGridRecipe(name: string, dir = GRID_RECIPES_DIR): WorkEnvelope {
  if (!RECIPE_NAME.test(name)) throw new Error(`invalid grid recipe name: ${name}`);
  const raw = parse(readFileSync(join(dir, `${name}.yaml`), 'utf8')) as unknown;
  const parsed = parseEnvelope(raw);
  if (!parsed.ok) throw new Error(`grid recipe ${name} is invalid: ${parsed.errors.join('; ')}`);
  return parsed.envelope;
}

export type RecipeItem = Partial<Omit<WorkEnvelope, 'schema' | 'kind' | 'verb' | 'gives'>> & {
  readonly target?: string;
};

export function envelopeFromRecipe(name: string, item: RecipeItem = {}, dir = GRID_RECIPES_DIR): WorkEnvelope {
  const base = readGridRecipe(name, dir);
  const parts = [base.do.trim()];
  if (item.target?.trim()) parts.push(`Target: ${item.target.trim()}`);
  if (item.do?.trim()) parts.push(item.do.trim());
  const candidate: WorkEnvelope = {
    ...base,
    do: parts.join('\n\n'),
    done: item.done?.length ? item.done : base.done,
    inputs: item.inputs ?? base.inputs,
    write: item.write ?? base.write,
    skills: item.skills ?? base.skills,
    brain: item.brain ?? base.brain,
    limits: item.limits ? { ...base.limits, ...item.limits } : base.limits,
    never: item.never ? [...base.never, ...item.never] : base.never,
    result: item.result ?? base.result,
    ask: item.ask ?? base.ask,
    ...(item.about !== undefined ? { about: item.about } : base.about !== undefined ? { about: base.about } : {}),
    ...(item.from !== undefined ? { from: item.from } : base.from !== undefined ? { from: base.from } : {}),
    ...(item.measurement !== undefined ? { measurement: item.measurement } : base.measurement !== undefined ? { measurement: base.measurement } : {}),
    ...(item.lessons !== undefined ? { lessons: item.lessons } : base.lessons !== undefined ? { lessons: base.lessons } : {}),
  };
  const parsed = parseEnvelope(candidate);
  if (!parsed.ok) throw new Error(`grid recipe ${name} item is invalid: ${parsed.errors.join('; ')}`);
  return parsed.envelope;
}

export function makeRecipeChunk(input: {
  readonly batch: string;
  readonly captain: string;
  readonly base: string;
  readonly places: number;
  readonly tries?: number;
  readonly recipe: string;
  readonly items: readonly RecipeItem[];
  readonly dir?: string;
}): Chunk {
  if (!Number.isSafeInteger(input.places) || input.places < 1) throw new Error('places must be a positive integer');
  if (!input.items.length) throw new Error('recipe chunk needs at least one item');
  const envelopes = input.items.map(item => envelopeFromRecipe(input.recipe, item, input.dir));
  const tries = input.tries ?? envelopes[0]!.limits.tries;
  if (!Number.isSafeInteger(tries) || tries < 1) throw new Error('tries must be a positive integer');
  return { batch: input.batch, captain: input.captain, base: input.base, places: input.places, tries, envelopes };
}
