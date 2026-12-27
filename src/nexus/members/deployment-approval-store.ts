// Public-build stand-in for src/nexus/members/deployment-approval-store.ts (release/public-export.yaml `replace:`). No ledger file is made; an approval cannot be asked for here.
const absent = (): never => { throw new Error('The member server is not part of this package. Sign in and connect this computer with the Elanous service.'); };

export function openDeploymentApprovalStore(_path: string, _now?: () => number) {
  return { create: absent, get: absent, approve: absent, poll: absent, close: (): void => {} };
}
