// Leaf type module (no imports) — the `res` section of the operating config, re-exported by policy.ts.
// user-config/schema.ts imports it from here so the config types do not pull the RES policy into every program (CHAIN-CUT-4).

export interface ResConfigSection {
  /** Guardian patrol mode: shadow (default) records VM start/stop as «would»; live executes them within budget. */
  readonly mode?: 'shadow' | 'live';
  /** RES tab not resident: exception cards go to OP and judgment is a capsule spawned on demand. */
  readonly dormant?: boolean;
  /** Commands the patrol runs in live mode for an allowed VM change; `{host}` is replaced by the host name. */
  readonly vmStartCommand?: string;
  readonly vmStopCommand?: string;
  /** Overrides of DEFAULT_RES_POLICY (same shape · partial per section · ill-typed fields ignored). */
  readonly policy?: Readonly<Record<string, unknown>>;
}
