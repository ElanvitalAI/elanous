#!/usr/bin/env bun
// Thin zero-logic wrapper for host-maint (RES-OPS-SCRIPTS-ABSORB · logic lines = 0).
import { runResOpsCli } from '../../src/kit/res-ops/cli.js';

process.exitCode = await runResOpsCli('host-maint', process.argv.slice(2));
