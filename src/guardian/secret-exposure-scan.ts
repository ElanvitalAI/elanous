// Compatibility facade — canonical implementation lives in `src/kit/guard/secret-exposure-scan.ts` (GUARDIAN-HOOKS-TO-KIT-GUARD).
export * from '../kit/guard/secret-exposure-scan.js';
import { runSecretExposureScanCli } from '../kit/guard/secret-exposure-scan.js';

if (import.meta.main) {
  runSecretExposureScanCli();
}
