import policy from '../../graphs/policies/member-relay-enrollment.yaml';
const values = policy as unknown as {
    maxAttestationTtlMs: number;
    connectAddressTries: number;
    connectAddressRetryMs: number;
    connectAddressMaxWaitMs: number;
    addressDoorAskMs: number;
    addressDoorTimeoutMs: number;
    defaultRelayUrl: string;
    glassesPageUrl: string;
    memberOrigin: string;
    arrivalBodyBytes: number;
    arrivalBodyMs: number;
    signInPageUrl: string;
    attestationTtlMs: number;
    revokeTtlMs: number;
    revokeRetryMs: number;
    clockSkewMs: number;
    maxBodyBytes: number;
    reportMaxBodyBytes: number;
    requestTimeoutMs: number;
    memberStoreTimeoutMs: number;
    renewFraction: number;
    renewJitterFraction: number;
    retryInitialMs: number;
    retryMaxMs: number;
    expiryPollMs: number;
    freeDevicesMax: number;
    freeMonthlyBytes: number;
    freeSlowBytesPerSecond: number;
    freeSlowBurstBytes: number;
    freeSlowDayBytes: number;
    freeSlowestBytesPerSecond: number;
};
if (![values.memberStoreTimeoutMs, values.reportMaxBodyBytes, values.freeMonthlyBytes, values.freeSlowBytesPerSecond, values.freeSlowBurstBytes,
  values.freeSlowDayBytes, values.freeSlowestBytesPerSecond].every(value => Number.isSafeInteger(value) && value > 0)
  || values.freeSlowestBytesPerSecond > values.freeSlowBytesPerSecond) throw new Error('invalid relay monthly policy');
export const enrollmentPolicy = Object.freeze(values);
