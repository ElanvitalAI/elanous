// ELAN-SIM-ELS-SURFACE — right sidetab mode `sim` (내부 문서 `ELS-UI-YAML` §11 · ELAN-SIM.md §6g). Glue only: the generic
// YAML screen host (ui-screen-host.ts) on graphs/ui/screens/elan-sim.yaml ⊕ the Elan Sim engine door (ui-doors/elan-sim.ts), joined
// by the binding hub (ui-bind.ts): the door publishes `run:elan-sim/*`, the hub pushes to the ONE open layer (coalesced to 4 Hz,
// no polling timer — a single one-shot flush only when a push was held back) and a push is what repaints. A render always draws the
// latest published values (coalescing limits repaints, never shows a stale frame).
// No widget code here — the screen is YAML; every key becomes an authorized emit (graphs/policies/els-ui-effects.yaml).
// The engine runs in the TEST universe only; no key of this view reaches an operating pane.
import type { RightAnswer, RightView, RightViewDeps } from '../right-panel.js';
import { UiBindingHub, type UiBindingHubOptions } from '../ui-bind.js';
import { createElanSimDoor, type ElanSimDoor, type ElanSimDoorDeps } from '../ui-doors/elan-sim.js';
import { loadUiEffects } from '../ui-effects.js';
import { createUiScreenHost, loadScreenSource, type UiScreenHost, type UiValues } from '../ui-screen-host.js';

export const SIM_SCREEN_ID = 'elan-sim';
/** The screen's bound sources (the areas' props in graphs/ui/screens/elan-sim.yaml). */
export const SIM_BINDINGS = ['ui', 'agents', 'scenes', 'ticks', 'expect', 'alarms', 'mail', 'result'].map(k => `run:elan-sim/${k}`);
const LAYER = 'right-sim';

export interface SimView extends RightView {
  readonly door: ElanSimDoor;
  readonly host: UiScreenHost;
  readonly hub: UiBindingHub;
  /** Pushes the hub delivered to this layer (observability · tests). */
  readonly pushes: () => number;
}

export function createSimView(deps: RightViewDeps, doorDeps: Omit<ElanSimDoorDeps, 'changed'> & { readonly hub?: UiBindingHubOptions } = {}): SimView {
  const hub = new UiBindingHub(doorDeps.hub);
  let snapshot: UiValues = {};
  let pushes = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  // A push repaints — never synchronously: the slot calls create() and render() from inside its own render, so a synchronous
  // changed() there would re-enter it (create before the instance is kept = an endless new view · aws2 pregate 12-12 stack overflow).
  let ready = false;
  let repaintQueued = false;
  hub.openLayer(LAYER, SIM_BINDINGS, () => {
    pushes += 1;
    if (!ready || repaintQueued) return;
    repaintQueued = true;
    queueMicrotask(() => { repaintQueued = false; deps.changed(); });
  });
  const publish = (): void => {
    const values = door.values();
    snapshot = Object.fromEntries(SIM_BINDINGS.filter(uri => values[uri] !== undefined).map(uri => [uri, values[uri]]));
    let held = false;
    for (const uri of SIM_BINDINGS) {
      // an absent value is published as undefined (the hub keeps it as a value, not «missing»); the host reads `snapshot`, which
      // drops undefined — so the `when:` areas hide
      const res = hub.publish(uri, Object.hasOwn(values, uri) ? values[uri] : undefined);
      if (res.ok && res.notifiedLayers.length === 0) held = true;
    }
    if (held && !flushTimer && doorDeps.hub?.now === undefined) {
      flushTimer = setTimeout(() => { flushTimer = undefined; hub.flushCoalesced(); }, 250);   // one-shot · ELS-UI-YAML §5 4 Hz
      (flushTimer as { unref?: () => void }).unref?.();
    }
  };
  const door: ElanSimDoor = createElanSimDoor({ ...doorDeps, changed: () => publish() });
  publish();
  hub.flushCoalesced();
  ready = true;
  let source: ReturnType<typeof loadScreenSource> | undefined;
  const verbs = loadUiEffects();
  const host = createUiScreenHost({
    source: () => (source ??= loadScreenSource(SIM_SCREEN_ID)),
    values: () => snapshot,
    verbs,
    // route by the registry's door (graphs/policies/els-ui-effects.yaml): this view owns the elan-sim door only
    run: (verb, args) => { if (verbs.get(verb)?.door === 'elan-sim') door.run(verb, args); },
  });
  return {
    id: 'sim',
    title: 'Sim',
    door,
    target: door.target,
    host,
    hub,
    pushes: () => pushes,
    render: (size, focused) => { hub.flushCoalesced(); return host.render(size, focused); },
    key: (bytes): RightAnswer => host.key(bytes),
    park: () => { if (flushTimer) { clearTimeout(flushTimer); flushTimer = undefined; } },
    dispose: () => { if (flushTimer) clearTimeout(flushTimer); hub.closeLayer(LAYER); },
  };
}
