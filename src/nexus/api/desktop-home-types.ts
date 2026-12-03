// DESKTOP-HOME-FIRST-SCREEN — the part of an open decision (GET /v1/decisions?status=open) the desktop Home reads.
export interface OpenDecisionLike {
  readonly id: string;
  readonly title: string;
  readonly situation?: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly recommendation?: { readonly option: string; readonly why: string } | { readonly skipped: true; readonly reason: string };
  readonly scqa?: { readonly c?: string };
  readonly irreversible?: boolean;
}
