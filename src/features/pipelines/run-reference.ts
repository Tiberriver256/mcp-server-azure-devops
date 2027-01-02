import type { WebApi } from 'azure-devops-node-api';
import type {
  Build,
  BuildDefinitionReference,
} from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { z } from 'zod';

/**
 * Mirrors `BuildQueryOrder.QueueTimeDescending` from
 * `azure-devops-node-api/interfaces/BuildInterfaces.js` without loading the
 * full Build interfaces bundle at startup.
 */
export const BUILD_QUERY_ORDER_QUEUE_TIME_DESCENDING = 4;
import { normalizeAdoFolderPath } from '../../shared/domain/ado-identifiers.ts';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/index.ts';

/**
 * Human-friendly ways to reference a pipeline and one of its runs.
 * Exactly one of `pipelineId` / `pipelineName` may identify the pipeline and
 * exactly one of `runId` / `buildNumber` identifies the run.
 */
export interface RunReferenceInput {
  pipelineId?: number | undefined;
  pipelineName?: string | undefined;
  runId?: number | undefined;
  buildNumber?: string | undefined;
}

export interface ResolvedRunReference {
  runId: number;
  pipelineId?: number | undefined;
}

const MAX_CANDIDATES_SHOWN = 10;

export const projectIdField = z
  .string()
  .optional()
  .describe(
    'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
  );

export const runIdField = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe(
    'Pipeline run (build) ID. Alternatively provide buildNumber together with pipelineName or pipelineId',
  );

const optionalPipelineIdBase = z.number().int().min(1).optional();

export const pipelineIdField = optionalPipelineIdBase.describe(
  'Optional pipeline numeric ID that scopes buildNumber lookups',
);

export const validatedPipelineIdField = optionalPipelineIdBase.describe(
  'Optional pipeline numeric ID that scopes buildNumber lookups and validates the run belongs to this pipeline',
);

export const pipelineNameField = z
  .string()
  .trim()
  .min(1)
  .optional()
  .describe(
    'Pipeline (build definition) name, as shown in the Azure DevOps UI. Alternative to pipelineId. ' +
      'Prefix it with its folder path to disambiguate pipelines that share a name (for example, "Backend/Deploy" or "/Deploy" for the root folder).',
  );

export const buildNumberField = z
  .string()
  .trim()
  .min(1)
  .optional()
  .describe(
    'Build number or run name as shown in the Azure DevOps UI (for example, "20240115.3"). Alternative to runId. ' +
      'Combine with pipelineName or pipelineId to make it unambiguous.',
  );

/**
 * Validation shared by all schemas that accept a run reference.
 */
export function refineRunReference(
  data: RunReferenceInput,
  ctx: z.RefinementCtx,
): void {
  if (data.pipelineId !== undefined && data.pipelineName !== undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'Provide either pipelineId or pipelineName, not both',
      path: ['pipelineName'],
    });
  }

  if (data.runId !== undefined && data.buildNumber !== undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'Provide either runId or buildNumber, not both',
      path: ['buildNumber'],
    });
  }

  if (data.runId === undefined && data.buildNumber === undefined) {
    ctx.addIssue({
      code: 'custom',
      message:
        'Either runId or buildNumber (ideally together with pipelineName or pipelineId) is required',
      path: ['runId'],
    });
  }
}

/**
 * Validation for schemas that need a pipeline but no run.
 */
export function refinePipelineReference(
  data: Pick<RunReferenceInput, 'pipelineId' | 'pipelineName'>,
  ctx: z.RefinementCtx,
): void {
  if (data.pipelineId !== undefined && data.pipelineName !== undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'Provide either pipelineId or pipelineName, not both',
      path: ['pipelineName'],
    });
  }

  if (data.pipelineId === undefined && data.pipelineName === undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'Either pipelineId or pipelineName is required',
      path: ['pipelineId'],
    });
  }
}

/**
 * Splits an optional folder prefix from a pipeline name.
 * "\\Backend\\Deploy" or "Backend/Deploy" -> { folder: "\\Backend", name: "Deploy" }
 * A leading separator without folders ("/Deploy" or "\\Deploy") targets the root folder.
 */
export function parsePipelineName(input: string): {
  name: string;
  folder?: string;
} {
  const trimmed = input.trim();
  const hasLeadingSeparator = /^[\\/]/.test(trimmed);
  const segments = trimmed
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0);

  const name = segments.pop() ?? trimmed;
  if (segments.length === 0) {
    return hasLeadingSeparator ? { name, folder: '\\' } : { name };
  }

  return { name, folder: `\\${segments.join('\\')}` };
}

function normalizeFolder(path: string | undefined): string {
  return normalizeAdoFolderPath(path).toLowerCase();
}

function describeDefinition(definition: BuildDefinitionReference): string {
  const folder = (definition.path ?? '')
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0)
    .join('/');
  const fullName = folder ? `${folder}/${definition.name}` : definition.name;
  return `${fullName} (id ${definition.id})`;
}

function describeCandidates(lines: string[]): string {
  const shown = lines.slice(0, MAX_CANDIDATES_SHOWN).map((line) => `- ${line}`);
  if (lines.length > MAX_CANDIDATES_SHOWN) {
    shown.push(`- ... and ${lines.length - MAX_CANDIDATES_SHOWN} more`);
  }
  return shown.join('\n');
}

/**
 * Resolves a pipeline (build definition) name to its numeric ID.
 */
export async function resolvePipelineIdByName(
  connection: WebApi,
  projectId: string,
  pipelineName: string,
): Promise<number> {
  const { name, folder } = parsePipelineName(pipelineName);
  const buildApi = await connection.getBuildApi();

  const rawDefinitions = await buildApi.getDefinitions(projectId, name);
  if (!rawDefinitions) {
    throw new AzureDevOpsResourceNotFoundError(
      `Pipeline "${pipelineName}" not found in project ${projectId}.`,
    );
  }
  const definitions = rawDefinitions as BuildDefinitionReference[];

  const matches = definitions.filter(
    (definition): definition is BuildDefinitionReference & { id: number } =>
      typeof definition.id === 'number' &&
      definition.name?.toLowerCase() === name.toLowerCase() &&
      (folder === undefined ||
        normalizeFolder(definition.path) === normalizeFolder(folder)),
  );

  const firstMatch = matches[0];
  if (matches.length === 1 && firstMatch !== undefined) {
    return firstMatch.id;
  }

  if (matches.length > 1) {
    throw new AzureDevOpsValidationError(
      `Pipeline name "${pipelineName}" is ambiguous in project ${projectId}. ` +
        `Prefix it with its folder path (e.g. "Folder/${name}") or use pipelineId:\n` +
        describeCandidates(matches.map(describeDefinition)),
    );
  }

  // No exact match: look for similar names to give the caller something to work with.
  const suggestions =
    (await buildApi
      .getDefinitions(projectId, `*${name}*`)
      .catch((): BuildDefinitionReference[] => [])) ?? [];

  const hint =
    suggestions.length > 0
      ? `\nDid you mean one of:\n${describeCandidates(suggestions.map(describeDefinition))}`
      : '';

  throw new AzureDevOpsResourceNotFoundError(
    `Pipeline "${pipelineName}" not found in project ${projectId}.${hint}`,
  );
}

function describeBuild(build: Build): string {
  const parts = [`runId ${build.id}`];
  if (build.definition?.name) {
    parts.push(
      `pipeline "${build.definition.name}" (id ${build.definition.id})`,
    );
  }
  if (build.queueTime) {
    const queuedAt = new Date(build.queueTime);
    if (!Number.isNaN(queuedAt.getTime())) {
      parts.push(`queued ${queuedAt.toISOString()}`);
    }
  }
  return parts.join(', ');
}

/**
 * Resolves a build number (run name) to the numeric run ID.
 */
export async function resolveRunIdByBuildNumber(
  connection: WebApi,
  projectId: string,
  buildNumber: string,
  pipelineId?: number,
): Promise<{ runId: number; pipelineId?: number | undefined }> {
  const buildApi = await connection.getBuildApi();

  const rawBuilds = await buildApi.getBuilds(
    projectId,
    typeof pipelineId === 'number' ? [pipelineId] : undefined,
    undefined,
    buildNumber,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    MAX_CANDIDATES_SHOWN + 1,
    undefined,
    undefined,
    undefined,
    BUILD_QUERY_ORDER_QUEUE_TIME_DESCENDING,
  );
  const scope =
    typeof pipelineId === 'number'
      ? `pipeline ${pipelineId} in project ${projectId}`
      : `project ${projectId}`;
  if (!rawBuilds) {
    throw new AzureDevOpsResourceNotFoundError(
      `No run with build number "${buildNumber}" found for ${scope}.`,
    );
  }
  const builds = rawBuilds as Build[];

  // The API treats "*" in buildNumber as a wildcard, so verify exact matches.
  const matches = builds.filter(
    (build): build is Build & { id: number } =>
      typeof build.id === 'number' &&
      (build.buildNumber === undefined ||
        build.buildNumber.toLowerCase() === buildNumber.toLowerCase()),
  );

  if (matches.length === 0) {
    throw new AzureDevOpsResourceNotFoundError(
      `No run with build number "${buildNumber}" found for ${scope}. ` +
        'It may have been deleted by retention policies.',
    );
  }

  if (matches.length > 1) {
    const advice =
      typeof pipelineId === 'number'
        ? 'Use runId to pick one'
        : 'Add pipelineName or pipelineId, or use runId';
    throw new AzureDevOpsValidationError(
      `Build number "${buildNumber}" matches ${matches.length > MAX_CANDIDATES_SHOWN ? 'more than ' + MAX_CANDIDATES_SHOWN : matches.length} runs for ${scope}. ${advice}:\n` +
        describeCandidates(matches.map(describeBuild)),
    );
  }

  const [build] = matches;
  if (build === undefined) {
    throw new AzureDevOpsResourceNotFoundError(
      `No run with build number "${buildNumber}" found for ${scope}. ` +
        'It may have been deleted by retention policies.',
    );
  }
  return {
    runId: build.id,
    pipelineId:
      typeof build.definition?.id === 'number'
        ? build.definition.id
        : pipelineId,
  };
}

/**
 * Resolves a pipeline reference (ID or name) to a numeric pipeline ID.
 */
export async function resolvePipelineReference(
  connection: WebApi,
  projectId: string,
  input: Pick<RunReferenceInput, 'pipelineId' | 'pipelineName'>,
): Promise<number | undefined> {
  if (typeof input.pipelineId === 'number') {
    return input.pipelineId;
  }

  if (input.pipelineName) {
    return resolvePipelineIdByName(connection, projectId, input.pipelineName);
  }

  return undefined;
}

/**
 * Resolves any supported combination of pipeline/run identifiers to numeric IDs.
 */
export async function resolveRunReference(
  connection: WebApi,
  projectId: string,
  input: RunReferenceInput,
): Promise<ResolvedRunReference> {
  const pipelineId = await resolvePipelineReference(
    connection,
    projectId,
    input,
  );

  if (typeof input.runId === 'number') {
    return { runId: input.runId, pipelineId };
  }

  if (input.buildNumber) {
    return resolveRunIdByBuildNumber(
      connection,
      projectId,
      input.buildNumber,
      pipelineId,
    );
  }

  throw new AzureDevOpsValidationError(
    'Either runId or buildNumber is required to identify a pipeline run',
  );
}
