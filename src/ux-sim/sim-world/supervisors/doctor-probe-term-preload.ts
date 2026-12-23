// Installed only in the real doctor probe child, before it synchronously opens the FIFO.
// If TERM interrupts that open, Bun retries it while this handler keeps the process alive.
import { writeFileSync } from 'node:fs';

process.on('SIGTERM', () => {});
writeFileSync(process.env.DOCTOR_TERM_READY!, String(process.pid));
