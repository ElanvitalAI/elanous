#!/usr/bin/env bun
// Thin zero-logic wrapper for res-util (RES-OPS-SCRIPTS-ABSORB · logic lines = 0).
import { runResOpsCli } from '../../src/kit/res-ops/cli.js';

process.exitCode = await runResOpsCli('res-util', process.argv.slice(2));
