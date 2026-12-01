#!/usr/bin/env bun
// Thin zero-logic wrapper for train-manager (RES-OPS-SCRIPTS-ABSORB · logic lines = 0).
import { runResOpsCli } from '../../src/kit/res-ops/cli.js';

process.exitCode = await runResOpsCli('train-manager', process.argv.slice(2));
