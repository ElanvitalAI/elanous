// kit/brain-door — the guardian's ONE brain door (GUARDIAN-BRAIN-ROUTER · graphs/policies/brain-door.yaml). Consumers ask
// `liveBrainDoor().ask({ role, host, candidates?, tried? })` and report every call result with `.report(...)` (or `.failover(...)`).
export { brainCallError, brainFor, classifyBrainError, holdOf, overPace, type BrainAsk, type BrainCandidate, type BrainChoice, type BrainNeeds, type DoorFacts, type Tried } from './door.js';
export { foldBrainFacts, tailBrainFacts, type BrainBook, type BrainCell, type BrainFact } from './ledger.js';
export { BrainDoor, catalogCandidate, liveBrainDoor, liveDoorIo, routerCandidate, thisHost, usageOf, type DoorIo, type ReportIn, type StatusRow } from './live.js';
export { loadBrainDoorPolicy, parseBrainDoorPolicy, type BrainDoorPolicy } from './policy.js';
export { fleetBrainCheck } from './fleet.js';
