// DESKTOP-OVERVIEW-GRID — the page side of graphs/policies/desktop-overview.yaml (webpack hands the YAML over as text;
// bun test as the parsed object). Rules = src/maturity/desktop-overview.ts · src/maturity/desktop-picker-supply.ts.

import { parse } from 'yaml';
import overviewPack from '../../../../graphs/policies/desktop-overview.yaml';
import { parseDesktopOverviewPolicy, type DesktopOverviewPolicy } from '../../../../src/maturity/desktop-overview';

export function loadDesktopOverviewPolicy(raw: unknown): DesktopOverviewPolicy {
  return parseDesktopOverviewPolicy(typeof raw === 'string' ? parse(raw) : raw);
}

export const DESKTOP_OVERVIEW: DesktopOverviewPolicy = loadDesktopOverviewPolicy(overviewPack);
