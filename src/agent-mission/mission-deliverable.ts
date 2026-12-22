// MISSION-DELIVERABLE-KIND — what a mission says it makes decides whether it must leave a commit. The kinds and the answer come from
// the fleet policy (worker-fleet.yaml deliverable_runtime → done_artifact), never from the prompt's words.

const load = async () => {
  const [{ loadChildHarnessEngineSettings, bodyNeedsCheckout }, { workerFleetPolicyPath }] = await Promise.all([
    import('../worker/child-harness-graph.js'), import('../worker/fleet-policy.js')]);
  return { settings: loadChildHarnessEngineSettings(workerFleetPolicyPath()), bodyNeedsCheckout };
};

/** The refusal line for a kind the policy does not name, or null. */
export async function refuseMissionDeliverable(kind: string): Promise<string | null> {
  const kinds = Object.keys((await load()).settings.deliverableRuntime);
  return kinds.includes(kind) ? null : `--deliverable: ${kinds.join(' · ')}`;
}

/** true = the mission must commit (code) · false = its answer is the result · undefined = the mission named no kind. */
export async function missionNeedsCommit(record: { readonly deliverable?: string }): Promise<boolean | undefined> {
  if (!record.deliverable) return undefined;
  const { settings, bodyNeedsCheckout } = await load();
  return bodyNeedsCheckout(settings, record.deliverable);
}
