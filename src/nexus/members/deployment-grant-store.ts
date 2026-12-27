// Public-build stand-in for src/nexus/members/deployment-grant-store.ts (release/public-export.yaml `replace:`). No ledger file is made; no grant is ever issued or recognised here.
const absent = (): never => { throw new Error('The member server is not part of this package. Sign in and connect this computer with the Elanous service.'); };

export interface DeploymentGrantBinding {
  readonly memberId: string;
  readonly appSlug: string;
  readonly runId: string;
  readonly deploymentId: string;
  readonly sourceHead: string;
  readonly artifactDigest: string;
  readonly relayKeyId: string;
}

export function openDeploymentGrantStore(_path: string, _now?: () => number) {
  return { issue: absent, byCredential: absent, byId: absent, revoke: absent, close: (): void => {} };
}
