// The one list of what a graph that is not ours may call: graphs/policies/weave-owner-save.yaml `parts` and `handlers`, with a step for each.
import policy from '../../graphs/policies/weave-owner-save.yaml';

const stepOf = (list: Readonly<Record<string, unknown>>, name: string): 1 | 2 | 3 | 4 | 'owner' => {
  const step = Object.hasOwn(list, name) ? list[name] : 4;   // not written = never
  return step === 1 || step === 2 || step === 3 || step === 'owner' ? step : 4;
};
/** `owner`: the graph was saved by the owner of this PC in our window (owner-saves.ts). */
export const openPart = (graphId: string, owner = false): boolean => { const step = stepOf(policy.parts, graphId); return step === 1 || (owner && step === 'owner'); };
export const openHandler = (recipe: string): boolean => stepOf(policy.handlers, recipe.replace(/^handler:/u, '')) === 1;
