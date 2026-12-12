import { negotiateVersionFromLocation } from '../../shared/api-version.ts';
import type { ApiResourceLocationLike } from '../../shared/api-version.ts';
import { createVsoApiVersionNegotiator } from '../../shared/http/api-version-client.ts';
import type {
  ApiClientWithVsoClient,
  VsoAreaVersionRequest,
  VsoClientLike,
} from '../../shared/http/api-version-client.ts';

export type { ApiClientWithVsoClient, ApiResourceLocationLike, VsoClientLike };
export { negotiateVersionFromLocation };

export const PIPELINES_AREA = 'pipelines';
export const PIPELINES_LOCATION_ID = '28e1305e-2afe-47bf-abaf-cbb0e6a91988';
export const PIPELINE_RUNS_LOCATION_ID = '7859261e-d2e9-4a68-b820-a5d84cc5bb3d';
export const PIPELINE_APPROVALS_LOCATION_ID =
  '37794717-f36f-4d78-b2bf-4dc30d0cfbcd';

export const BUILD_AREA = 'build';
export const BUILD_TIMELINE_LOCATION_ID =
  '8baac422-4c6e-4de5-8532-db96d92acffa';
export const BUILD_LOGS_LOCATION_ID = '35a80daf-7f30-45fc-86e8-6b813d9c90df';

export const PIPELINES_UNSUPPORTED_ERROR_MESSAGE =
  'Azure DevOps Pipelines YAML API is not available on this server (Azure DevOps Server 2019 / API version 5.0 does not support _apis/pipelines). It requires Azure DevOps Server 2020 (API version 6.0-preview.1) or later, or Azure DevOps Services. For classic builds on Server 2019, use Build-based tools such as pipeline_timeline, get_pipeline_log, or get_build_test_results.';

export type NegotiatePipelineApiVersionOptions = VsoAreaVersionRequest;

const pipelineNegotiator = createVsoApiVersionNegotiator();

/**
 * Negotiate an endpoint-specific `api-version` via `VsoClient` `OPTIONS /_apis/{area}`.
 * - Caches area catalogs per `(baseUrl, area)` so `OPTIONS` runs once per area.
 * - Throws `AzureDevOpsValidationError` when `OPTIONS` succeeds and the endpoint is absent
 *   (e.g., `_apis/pipelines` on Azure DevOps Server 2019).
 * - Gracefully falls back to `fallbackApiVersion` when `vsoClient` is absent (unit-test mocks)
 *   or `OPTIONS` fails transiently.
 */
export async function negotiatePipelineApiVersion(
  options: NegotiatePipelineApiVersionOptions,
): Promise<string> {
  return await pipelineNegotiator.negotiate(options);
}

/**
 * Detect `VsoClient.getVersioningData` failures caused by `_apis/pipelines` being absent
 * on Azure DevOps Server 2019 (5.0).
 */
export function isUnsupportedPipelinesLocationError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const msg = error.message;
  return (
    /failed to find api location.*area:\s*pipelines/i.test(msg) ||
    msg.toLowerCase().includes(PIPELINES_LOCATION_ID) ||
    msg.toLowerCase().includes(PIPELINE_RUNS_LOCATION_ID) ||
    msg.toLowerCase().includes(PIPELINE_APPROVALS_LOCATION_ID)
  );
}

export function clearPipelineApiVersionCache(): void {
  pipelineNegotiator.clear();
}
