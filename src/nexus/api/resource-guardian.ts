import { projectResourceGuardianStatus } from './resource-guardian-diagnosis.js';

/** Project the last guardian decision only. This endpoint never triggers collection or cleanup. */
export function handleResourceGuardianApi(): Response {
  return projectResourceGuardianStatus();
}
