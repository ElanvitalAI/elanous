// Immune kit contract (ELAN-HEMATO-IMMUNE §4 · T0). Pure types — no I/O.
export type ImmuneZone = 'queue' | 'host' | 'ledger' | 'pr' | 'loop' | 'hand' | 'spot' | 'receipt' | 'desktop';
export interface AntigenSignature { zone: ImmuneZone; antigen: string; cause: string; target: string; }
export const signatureKey = (s: AntigenSignature): string => `${s.zone}:${s.antigen}:${s.cause}`;
export interface Evidence { observedAt: string; door: string; line: string; }
export type TreatmentGrade = 'auto' | 'owner-confirm' | 'signal-only';
export interface Treatment { action: string; target: string; undo: string; grade: TreatmentGrade; }
export type MemoryKind = 't-memory' | 't-prune' | 'b-memory' | 'treg-rule' | 'hitl-answer' | 'invalidation';
export interface MemoryRow { kind: MemoryKind; key: string; at: string; body: Record<string, unknown>; }
export interface TregVerdict { allow: boolean; reason: string; }
