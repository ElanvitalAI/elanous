import type { GoalContract } from '../kit/goal-contract/index.js';

export const orgAuthorities = ['coordinator', 'super', 'supervisor', 'hand'] as const;
export type OrgAuthority = typeof orgAuthorities[number];
export type OrgLevel = 'L0' | 'L1' | 'L2' | 'L3';

export interface OrgRegistryRow {
  id: string;
  kind: 'seat' | 'loop';
  authority: OrgAuthority;
  active: boolean;
  l0?: string;
  definitionId?: string;
}

export interface OrgRegistrySnapshot {
  rows: readonly OrgRegistryRow[];
  definitions: readonly string[];
}

export interface OrgProfile {
  level: OrgLevel;
  allowedActions: readonly string[];
}

export type OrgPolicy = Readonly<Record<OrgAuthority, OrgProfile>>;
export type OrgCell = OrgRegistryRow & OrgProfile & { color: 'green' | 'gray' };
export interface OrgDiagnostic {
  severity: 'RED';
  code: 'unregistered-cell' | 'duplicate-cell' | 'bodyless-definition';
  id: string;
}
export interface OrgChart {
  cells: OrgCell[];
  diagnostics: OrgDiagnostic[];
}

export function isOrgAuthority(value: unknown): value is OrgAuthority {
  return orgAuthorities.some(authority => authority === value);
}

/** Stamp the version for both freshly planned and inherited organization goals. */
export function authorOrgGoalContract(planned: Omit<GoalContract, 'contract'>): GoalContract {
  return { ...planned, contract: 'goal-contract@1' };
}
