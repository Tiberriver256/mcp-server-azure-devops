import { mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import type { ToolContext } from '../session/azure-devops-session.ts';

export const CALLER_ID = '55555555-5555-4555-8555-555555555555';
export const ITERATION_ID = '10000000-0000-4000-8000-000000000002';
export const MEMBER_ID = '66666666-6666-4666-8666-666666666666';

export interface WorkPlanningFixtures {
  readonly workApi?: Record<string, unknown>;
  readonly witApi?: Record<string, unknown>;
  readonly connectResult?: unknown;
  readonly identities?: readonly unknown[];
}

/**
 * Minimal `ToolContext` for work planning tools: a mocked `WebApi` that serves
 * `getWorkApi`, `getWorkItemTrackingApi`, and `connect`, plus a mocked
 * identities endpoint for `resolveIdentityId`.
 */
export function makeWorkPlanningCtx(fixtures: WorkPlanningFixtures = {}): {
  ctx: ToolContext;
  webApi: WebApi;
  getWebApi: ReturnType<typeof mock.fn>;
  requestMock: ReturnType<typeof mock.fn>;
} {
  const webApi = {
    connect: mock.fn(() =>
      Promise.resolve(
        fixtures.connectResult ?? {
          authenticatedUser: {
            id: CALLER_ID,
            providerDisplayName: 'Ada Lovelace',
            properties: { Account: { $value: 'ada@contoso.com' } },
          },
        },
      ),
    ),
    getWorkApi: mock.fn(() => Promise.resolve(fixtures.workApi ?? {})),
    getWorkItemTrackingApi: mock.fn(() =>
      Promise.resolve(fixtures.witApi ?? {}),
    ),
  } as unknown as WebApi;

  const requestMock = mock.fn(() =>
    Promise.resolve({
      status: 200,
      headers: {},
      data: { value: fixtures.identities ?? [] },
    }),
  );
  const getWebApi = mock.fn(() => Promise.resolve(webApi));
  const ctx = {
    config: { apiVersion: '7.1' },
    baseUrls: {
      type: 'services',
      identityBaseUrl: 'https://vssps.dev.azure.com/org',
    },
    getWebApi,
    resolveProjectId: (projectId?: string) => projectId ?? 'Demo',
    requestAzureDevOps: requestMock,
  } as unknown as ToolContext;

  return { ctx, webApi, getWebApi, requestMock };
}
