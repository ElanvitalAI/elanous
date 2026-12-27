// ELAN-BRAIN-RESULT-WIRING r1d — the node kinds whose runner takes the brain's picks and reports a per-pick result (KindRunResult.picked).
// An agent.yaml action may bind `node:` only to one of these kinds (agent-yaml lint) — a node that runs the same routine with or
// without a pick cannot carry a pick (the brain would read a routine act as its pick working, or a declared action could never run).
// Add a kind here only together with its runner's `picked` report and a scene.
export const PICK_AWARE_KINDS: readonly string[] = ['elan-organ.observe', 'judge-butler.tick', 'loop-scale-out.dispatch'];
