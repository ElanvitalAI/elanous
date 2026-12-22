/** Read-only UI projection. Layer is null until the isolation-ladder producer records it. */
export interface CapsuleDetail {
  readonly status: 'present' | 'gone';
  readonly layer: string | null;
  readonly isolation: string | null;
  readonly receipts: readonly { seq: number; at: string; kind: string; preview: string }[];
}
