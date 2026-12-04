// HQ-STANDBY-ALWAYS-READY (0.4.3 P1 · HQ-STANDBY-SWITCH §9) —
// Reusable standby HQ host-baseline readiness kit consumed by Guardian's resident pulse.
// Evaluates all 7 baseline items so the situation board `hq_standby` row stays green and CEO manual steps stay 0.

export interface StandbyBaselineProbe {
  readonly host: string;
  readonly agyLogin: boolean;
  readonly claudeLogin: boolean;
  readonly elsRegistered: boolean;
  readonly mirrorAccountCount: number;
  readonly expectedMirrorAccountCount: number;
  readonly colorterm: string | null;
  readonly fenceBinary: boolean;
  readonly triggerDefsSynced: boolean;
  readonly ceoManualSteps?: readonly string[];
}

export interface StandbyBaselineItem {
  readonly id: 'agy-login' | 'claude-login' | 'els-registered' | 'mirror-accounts' | 'colorterm' | 'fence-binary' | 'trigger-defs-synced';
  readonly ok: boolean;
  readonly detail: string;
  readonly remediation: string;
}

export interface StandbyBaselineVerdict {
  readonly host: string;
  readonly ready: boolean;
  readonly status: 'green' | 'red';
  readonly items: readonly StandbyBaselineItem[];
  readonly redItems: readonly string[];
  readonly ceoManualStepsRemaining: number | null;
  readonly situationLine: string;
  readonly incidentKey: string | null;
}


/** HQ-STANDBY-ALWAYS-READY: non-green verdict when the standby probe itself is unavailable or throws — the board row must never silently disappear. */
export function standbyProbeFailedVerdict(host: string, why: string): StandbyBaselineVerdict {
  const ids = ["agy-login", "claude-login", "els-registered", "mirror-accounts", "colorterm", "fence-binary", "trigger-defs-synced"] as const;
  const items: readonly StandbyBaselineItem[] = ids.map((id) => ({ id, ok: false, detail: `baseline probe failed: ${why}`, remediation: "restore standby baseline probe, then re-run pulse" }));
  return { host, ready: false, status: "red", items, redItems: [...ids], ceoManualStepsRemaining: null, situationLine: `standby baseline probe failed (${why}) — row kept non-green`, incidentKey: null };
}

export function evaluateStandbyBaseline(probe: StandbyBaselineProbe): StandbyBaselineVerdict {
  // Runtime data can arrive from untyped ports: truthy strings and fractional or
  // infinite counts are not evidence of readiness.
  const mirrorOk = Number.isSafeInteger(probe.expectedMirrorAccountCount) && probe.expectedMirrorAccountCount > 0
    && Number.isSafeInteger(probe.mirrorAccountCount) && probe.mirrorAccountCount >= probe.expectedMirrorAccountCount;
  const colortermOk = probe.colorterm === 'truecolor' || probe.colorterm === '24bit';
  const items: StandbyBaselineItem[] = [
    {
      id: 'agy-login',
      ok: probe.agyLogin === true,
      detail: probe.agyLogin === true ? 'agy second-device login active' : 'agy login missing on standby',
      remediation: 'verify agy second-device login on standby host',
    },
    {
      id: 'claude-login',
      ok: probe.claudeLogin === true,
      detail: probe.claudeLogin === true ? 'claude second-device login active' : 'claude login missing on standby',
      remediation: 'verify claude second-device login on standby host',
    },
    {
      id: 'els-registered',
      ok: probe.elsRegistered === true,
      detail: probe.elsRegistered === true ? 'els host registered and reachable' : 'standby missing from els host registry',
      remediation: 'derive and register standby host in els registry from federation.yaml',
    },
    {
      id: 'mirror-accounts',
      ok: mirrorOk,
      detail: `mirror accounts ${probe.mirrorAccountCount}/${probe.expectedMirrorAccountCount}`,
      remediation: 'push codex access mirrors to standby host',
    },
    {
      id: 'colorterm',
      ok: colortermOk,
      detail: `COLORTERM=${probe.colorterm ?? 'unset'}`,
      remediation: 'reinstall els supervisor plist with COLORTERM=truecolor',
    },
    {
      id: 'fence-binary',
      ok: probe.fenceBinary === true,
      detail: probe.fenceBinary === true ? 'hq-fence binary executable' : 'hq-fence binary missing or non-executable',
      remediation: 'install bundled package bin/hq-fence on standby host',
    },
    {
      id: 'trigger-defs-synced',
      ok: probe.triggerDefsSynced === true,
      detail: probe.triggerDefsSynced === true ? 'trigger definitions synced' : 'trigger definitions drifted from primary',
      remediation: 'sync trigger definitions onto standby mirror',
    },
  ];
  const redItems: string[] = items.filter((item) => !item.ok).map((item) => item.id);
  // Missing/malformed input is unknown, not proof that human steps are zero.
  const steps = probe.ceoManualSteps;
  const stepsValid = Array.isArray(steps) && steps.every((s) => typeof s === 'string' && s.trim().length > 0);
  const ceoManualStepsRemaining = stepsValid ? steps.length : null;
  if (typeof probe.host !== 'string' || !probe.host.trim()) redItems.push('host-unknown');
  const ready = redItems.length === 0 && ceoManualStepsRemaining === 0;
  const status: 'green' | 'red' = ready ? 'green' : 'red';
  const greenCount = items.length - redItems.length;
  const situationLine = ready
    ? `대기 본부(${probe.host}): 준비 완료 · ${greenCount}/${items.length} 초록 · 대표 손 단계 0`
    : `대기 본부(${probe.host}): 미준비 · 빨강 ${redItems.length}건 (${redItems.join(', ') || 'manual-step'}) · 대표 손 단계 ${ceoManualStepsRemaining ?? '미관측'}`;
  return {
    host: probe.host,
    ready,
    status,
    items,
    redItems,
    ceoManualStepsRemaining,
    situationLine,
    incidentKey: ready ? null : `hq-standby-not-ready:${probe.host}`,
  };
}
