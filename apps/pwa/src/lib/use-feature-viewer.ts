'use client';

import { useContext } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { FeatureViewer } from '../../../../src/members/feature-access-rules';

const UNKNOWN: FeatureViewer = {};

/** Initial paint never waits; the local service derives facts from its private member session. */
export function useFeatureViewer(): FeatureViewer {
  return useContext(DaemonContext)?.featureViewer ?? UNKNOWN;
}
