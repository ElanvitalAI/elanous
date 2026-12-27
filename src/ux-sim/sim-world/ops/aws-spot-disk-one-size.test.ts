import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './aws-spot-disk-one-size.js';

test('AWS-SPOT-DISK-ONE-SIZE · amd64 and arm64 get the policy disk, deleted with the machine', async () => {
  let observed: Readonly<Record<string, unknown>> | undefined;
  const ctx = {
    recorder: {
      event(kind: string, data?: Readonly<Record<string, unknown>>) {
        if (kind === 'aws-spot-disk-one-size') observed = data;
      },
    },
  } as unknown as SimWorldScenarioContext;

  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(observed).toEqual({
    size: 150, // source: #54334 policy providers.aws.diskGb
    amd: [{
      DeviceName: '/dev/sda1',
      Ebs: { VolumeSize: 150, VolumeType: 'gp3', DeleteOnTermination: true },
    }],
    arm: [{
      DeviceName: '/dev/sda1',
      Ebs: { VolumeSize: 150, VolumeType: 'gp3', DeleteOnTermination: true },
    }],
    own: [{
      DeviceName: '/dev/sda1',
      Ebs: { VolumeSize: 200, VolumeType: 'gp3', DeleteOnTermination: true },
    }],
    bigger: [{
      DeviceName: '/dev/sda1',
      Ebs: { VolumeSize: 160, VolumeType: 'gp3', DeleteOnTermination: true },
    }],
    other: [],
    gcp: 0,
  });
});
