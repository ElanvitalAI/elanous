import { simWorldScenarios as quotaLedgerScenarios } from '../ops/sub-quota-ledger.js';

export const simWorldScenarios = quotaLedgerScenarios.map((scene) => ({ ...scene, id: 'SUB-QUOTA-SENSE-1' }));
