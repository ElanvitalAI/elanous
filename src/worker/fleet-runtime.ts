/** A model id as a worker runs it (provider/model · acp `claude:…`/`agy:…` · `[1m]` suffix) — the same shape els/http.ts accepts
 *  for a pane's model. Never free text: it lands in an argv and in the registry row. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,127}$/; // not-policy: syntax shape of an id, not a routing rule

/** params.model → the brain id · null = none given · `{ bad }` = given but not a model id. */
export function spawnModel(params: Readonly<Record<string, unknown>> | undefined): string | null | { readonly bad: string } {
  const v = params?.model;
  if (v === undefined || v === null) return null;
  return typeof v === 'string' && MODEL_ID.test(v) ? v : { bad: typeof v === 'string' ? v : typeof v };
}

/** A runtime argv with its {goal} / {model} slots filled. A slot with no value throws — the fleet refuses before this. */
export function fillRuntimeArgv(argv: readonly string[], values: { readonly goal?: string; readonly model?: string | null }): string[] {
  return argv.map((a) => a.replace(/\{(goal|model)\}/g, (slot, name: 'goal' | 'model') => {
    const v = values[name];
    if (typeof v !== 'string' || !v) throw new Error(`runtime argv slot ${slot} has no value`);
    return v;
  }));
}
