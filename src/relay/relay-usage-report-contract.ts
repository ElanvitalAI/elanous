/** Relay-side contract for a future authenticated, durable monthly usage reporter.
 * This file declares no network endpoint and does not enable monthly limits.
 */

/** A stable id identifies the same bytes across retries, including after restart. */
export interface RelayUsageReport {
  readonly relayId: string;
  readonly memberId: string;
  /** Korean calendar month in YYYY-MM form, including for reports retried in a later month. */
  readonly month: string;
  readonly sequence: number;
  readonly bytes: number;
  /** Internal marker carried in a header; it does not change the report identity. */
  readonly nearRequested?: boolean;
}

export interface RelayUsageReceipt {
  readonly month: string;
  /** The server total for this month after applying this report at most once. */
  readonly totalBytes: number;
  readonly nearClaimed?: boolean;
}

/**
 * The transport must use a relay-only service credential, never a member token.
 * A successful receipt acknowledges exactly the submitted report. A failure must
 * leave it in the durable outbox for retry; callers retain the last known total.
 * The outbox and its sequence must be committed with the bytes they represent.
 */
export interface RelayUsageReporter {
  report(report: RelayUsageReport): Promise<RelayUsageReceipt>;
}
