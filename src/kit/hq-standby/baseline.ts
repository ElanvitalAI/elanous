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
  readonly ceoManualStepsRemaining: number;
  readonly situationLine: string;
  readonly incidentKey: string | null;
}

export function evaluateStandbyBaseline(probe: StandbyBaselineProbe): StandbyBaselineVerdict {
  const mirrorOk = probe.expectedMirrorAccountCount > 0 && probe.mirrorAccountCount >= probe.expectedMirrorAccountCount;
  const colortermOk = probe.colorterm === 'truecolor' || probe.colorterm === '24bit';
  const items: StandbyBaselineItem[] = [
    {
      id: 'agy-login',
      ok: probe.agyLogin,
      detail: probe.agyLogin ? 'agy second-device login active' : 'agy login missing on standby',
      remediation: 'verify agy second-device login on standby host',
    },
    {
      id: 'claude-login',
      ok: probe.claudeLogin,
      detail: probe.claudeLogin ? 'claude second-device login active' : 'claude login missing on standby',
      remediation: 'verify claude second-device login on standby host',
    },
    {
      id: 'els-registered',
      ok: probe.elsRegistered,
      detail: probe.elsRegistered ? 'els host registered and reachable' : 'standby missing from els host registry',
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
      ok: probe.fenceBinary,
      detail: probe.fenceBinary ? 'hq-fence binary executable' : 'hq-fence binary missing or non-executable',
      remediation: 'install bundled package bin/hq-fence on standby host',
    },
    {
      id: 'trigger-defs-synced',
      ok: probe.triggerDefsSynced,
      detail: probe.triggerDefsSynced ? 'trigger definitions synced' : 'trigger definitions drifted from primary',
      remediation: 'sync trigger definitions onto standby mirror',
    },
  ];
  const redItems = items.filter((item) => !item.ok).map((item) => item.id);
  const ceoManualStepsRemaining = (probe.ceoManualSteps ?? []).filter((s) => s.trim().length > 0).length;
  const ready = redItems.length === 0 && ceoManualStepsRemaining === 0;
  const status: 'green' | 'red' = ready ? 'green' : 'red';
  const greenCount = items.length - redItems.length;
  const situationLine = ready
    ? `대기 본부(${probe.host}): 준비 완료 · ${greenCount}/${items.length} 초록 · 대표 손 단계 0`
    : `대기 본부(${probe.host}): 미준비 · 빨강 ${redItems.length}건 (${redItems.join(', ') || 'manual-step'}) · 대표 손 단계 ${ceoManualStepsRemaining}`;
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
