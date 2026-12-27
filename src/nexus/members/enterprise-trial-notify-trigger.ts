// Public-build stand-in for src/nexus/members/enterprise-trial-notify-trigger.ts (release/public-export.yaml `replace:`). Company trial notices are sent by the member server, so nothing is scheduled.
export function startEnterpriseTrialNotifyTrigger(_deps?: { readonly schedule?: unknown }) {
  return {
    stop: (): void => {},
    tickNow: async () => ({ ok: false, trigger: 'manual' as const, emittedCount: 0, receipts: [], reason: 'The member server is not part of this package. Sign in and connect this computer with the Elanous service.' }),
  };
}
