// CANVAS-PORT-SECRET E1 (WORKFLOW-CANVAS §17.2) — a node names a connector the vault does not hold: the node does not run;
// it exits `needs-human` with a «connect <name>» card. Names only — a secret value never enters these objects.

/** CANVAS-PORT-SECRET E1 — a node's connector (graph secret name) the vault does not hold. Carries names only, never a value. */
export class GraphConnectorUnavailableError extends Error {
  constructor(readonly nodeId: string, readonly envName: string, readonly connector: string) {
    super(`graph secret unavailable for node ${nodeId} (${envName})`);
    this.name = 'GraphConnectorUnavailableError';
  }
}

/** The «connect <name>» card a needs-human connector exit carries (the connector's name only). */
export function connectorCard(connector: string): { kind: 'connect'; connector: string; title: string } {
  return { kind: 'connect', connector, title: `connect ${connector}` };
}
