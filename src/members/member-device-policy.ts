import policy from '../../graphs/policies/member-device-entitlements.yaml';
export interface MemberDevicePolicy {
  freeDevicesMax: number;
  clockSkewMs: number;
  challengeTtlMs: number;
  maxBodyBytes: number;
  maxLabelLength: number;
  entitlementRefreshMs: number;
  entitlementLifetimeMs: number;
  entitlementKeyId: string;
  publicKeys: Record<string, string>;
}
export const memberDevicePolicy = policy as unknown as MemberDevicePolicy;
