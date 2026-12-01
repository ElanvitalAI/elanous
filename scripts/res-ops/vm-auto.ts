#!/usr/bin/env bun
// Thin zero-logic wrapper for vm-auto (RES-OPS-SCRIPTS-ABSORB · logic lines = 0).
import { runResOpsCli } from '../../src/kit/res-ops/cli.js';

process.exitCode = await runResOpsCli('vm-auto', process.argv.slice(2));
