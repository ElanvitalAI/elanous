// Direct source entry bypasses bin/elanous.mjs; guard before loading CLI modules. The check itself is loaded in a test process only.
import { testProcessSignal } from '../instance/test-process-signal.js';

if ((import.meta.main || process.argv[1]?.replace(/\\/g, '/').endsWith('/src/index.ts')) && testProcessSignal())
  (require('../instance/test-cli-boot.js') as typeof import('../instance/test-cli-boot.js')).guardTestCliBoot();
