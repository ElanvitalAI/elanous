/** The device record the member server answers with; clients read it. */
export type MemberDeviceStatus = 'approved' | 'pending' | 'revoked';
export type MemberDeviceApprovalSource = 'first' | 'device' | 'recovery';

export interface MemberDevice {
  readonly deviceId: string;
  readonly memberId: string;
  readonly pubkeyFpr: string;
  readonly name: string;
  readonly platform: string;
  readonly appVersion: string;
  readonly status: MemberDeviceStatus;
  readonly approvedBy: MemberDeviceApprovalSource | null;
  readonly createdAt: string;
  readonly lastSeen: string;
  readonly revokedAt: string | null;
}
