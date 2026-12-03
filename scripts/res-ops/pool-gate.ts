#!/usr/bin/env bun
// Thin zero-logic wrapper for pool-gate (CODEX-VERSION-PIN-ALL-HOSTS · logic lines = 0).
import { runResOpsCli } from '../../src/kit/res-ops/cli.js';

process.exitCode = await runResOpsCli('pool-gate', process.argv.slice(2));
