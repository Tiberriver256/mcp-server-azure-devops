import type { WebApi } from 'azure-devops-node-api';
import type { IWorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi.js';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsError,
} from '../../../shared/errors/index.ts';
import { logError } from '../../../shared/logging.ts';
import type { SharedMetadataCacheHandle } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import {
  PROJECT_TEAMS_LOCATION_ID,
  resolveExpandIdentityParam,
} from '../list-teams/feature.ts';
import type {
  TeamProject,
  WebApiTeam,
} from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type { WorkItemField } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';

export const PROJECT_DETAILS_METADATA_CACHE_TTL_MS = 5 * 60 * 1_000;

// Type for work item type field with additional properties
interface WorkItemTypeField extends WorkItemField {
  isRequired?: boolean;
  isIdentity?: boolean;
  isPicklist?: boolean;
}

/**
 * Options for getting project details
 */
export interface GetProjectDetailsOptions {
  projectId: string;
  includeProcess?: boolean;
  includeWorkItemTypes?: boolean;
  includeFields?: boolean;
  includeTeams?: boolean;
  expandTeamIdentity?: boolean;
  sessionCache?: SharedMetadataCacheHandle;
  organizationKey?: string;
}

/**
 * Process information with work item types
 */
interface ProcessInfo {
  id: string;
  name: string;
  description?: string;
  isDefault: boolean;
  type: string;
  workItemTypes?: WorkItemTypeInfo[];
  hierarchyInfo?: {
    portfolioBacklogs?: {
      name: string;
      workItemTypes: string[];
    }[];
    requirementBacklog?: {
      name: string;
      workItemTypes: string[];
    };
    taskBacklog?: {
      name: string;
      workItemTypes: string[];
    };
  };
}

interface WorkItemTypeFieldInfo {
  name: string;
  referenceName: string;
  type: string;
  required?: boolean;
  isIdentity?: boolean;
  isPicklist?: boolean;
  description?: string;
}

/**
 * Work item type information with states and fields
 */
interface WorkItemTypeInfo {
  name: string;
  referenceName: string;
  description?: string;
  isDisabled: boolean;
  states?: {
    name: string;
    color?: string;
    stateCategory: string;
  }[];
  fields?: WorkItemTypeFieldInfo[];
}

/**
 * Project details response
 */
interface ProjectDetails extends TeamProject {
  process?: ProcessInfo;
  teams?: WebApiTeam[];
}

interface CachedWorkItemTypeSummary {
  readonly name?: string;
  readonly referenceName?: string;
  readonly description?: string;
}

interface TtlCacheEntry<T> {
  readonly value: T;
  readonly expiresAtMs: number;
}

function normalizeCacheSegment(value: string): string {
  return value.trim().toLowerCase();
}

function buildExpandIdentityCacheKey(
  organizationKey: string,
  projectId: string,
): string {
  return `projectDetails:expandIdentity:${normalizeCacheSegment(organizationKey)}\0${normalizeCacheSegment(projectId)}\0${PROJECT_TEAMS_LOCATION_ID}`;
}

function buildWorkItemTypesCacheKey(
  organizationKey: string,
  projectId: string,
): string {
  return `projectDetails:workItemTypes:${normalizeCacheSegment(organizationKey)}\0${normalizeCacheSegment(projectId)}`;
}

function buildWorkItemTypeFieldsCacheKey(
  organizationKey: string,
  projectId: string,
  workItemTypeName: string,
): string {
  return `projectDetails:workItemTypeFields:${normalizeCacheSegment(organizationKey)}\0${normalizeCacheSegment(projectId)}\0${normalizeCacheSegment(workItemTypeName)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === 'boolean';
}

function isValidTtlEntry(
  raw: unknown,
  nowMs: number,
): raw is { readonly value: unknown; readonly expiresAtMs: number } {
  return (
    isRecord(raw) &&
    'value' in raw &&
    typeof raw.expiresAtMs === 'number' &&
    Number.isFinite(raw.expiresAtMs) &&
    raw.expiresAtMs > nowMs
  );
}

function isCachedWorkItemTypeSummary(
  value: unknown,
): value is CachedWorkItemTypeSummary {
  return (
    isRecord(value) &&
    isOptionalString(value.name) &&
    isOptionalString(value.referenceName) &&
    isOptionalString(value.description)
  );
}

function isWorkItemTypeFieldInfo(
  value: unknown,
): value is WorkItemTypeFieldInfo {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.referenceName === 'string' &&
    typeof value.type === 'string' &&
    isOptionalBoolean(value.required) &&
    isOptionalBoolean(value.isIdentity) &&
    isOptionalBoolean(value.isPicklist) &&
    isOptionalString(value.description)
  );
}

function readCachedValue<T>(
  sessionCache: SharedMetadataCacheHandle | undefined,
  key: string,
  isValidValue: (value: unknown) => value is T,
): T | undefined {
  if (!sessionCache) {
    return undefined;
  }
  const raw = sessionCache.get(key);
  if (raw === undefined) {
    return undefined;
  }
  if (!isValidTtlEntry(raw, Date.now())) {
    sessionCache.delete(key);
    return undefined;
  }
  if (!isValidValue(raw.value)) {
    return undefined;
  }
  return raw.value;
}

function writeCachedValue<T>(
  sessionCache: SharedMetadataCacheHandle | undefined,
  key: string,
  value: T,
): void {
  if (!sessionCache) {
    return;
  }
  const entry: TtlCacheEntry<T> = {
    value,
    expiresAtMs: Date.now() + PROJECT_DETAILS_METADATA_CACHE_TTL_MS,
  };
  sessionCache.set(key, entry);
}

function cloneWorkItemTypeSummaries(
  items: readonly CachedWorkItemTypeSummary[],
): CachedWorkItemTypeSummary[] {
  return items.map((item) => ({
    ...(item.name !== undefined ? { name: item.name } : {}),
    ...(item.referenceName !== undefined
      ? { referenceName: item.referenceName }
      : {}),
    ...(item.description !== undefined
      ? { description: item.description }
      : {}),
  }));
}

function cloneWorkItemTypeFields(
  fields: readonly WorkItemTypeFieldInfo[],
): WorkItemTypeFieldInfo[] {
  return fields.map((field) => ({ ...field }));
}

function createFallbackFields(): WorkItemTypeFieldInfo[] {
  return [
    {
      name: 'Title',
      referenceName: 'System.Title',
      type: 'string',
      required: true,
    },
    {
      name: 'Description',
      referenceName: 'System.Description',
      type: 'html',
      required: false,
    },
  ];
}

/**
 * Get detailed information about a project
 *
 * @param connection The Azure DevOps WebApi connection
 * @param options Options for getting project details
 * @returns The project details
 * @throws {AzureDevOpsResourceNotFoundError} If the project is not found
 */
export async function getProjectDetails(
  connection: WebApi,
  options: GetProjectDetailsOptions,
): Promise<ProjectDetails> {
  try {
    const {
      projectId,
      includeProcess = false,
      includeWorkItemTypes = false,
      includeFields = false,
      includeTeams = false,
      expandTeamIdentity = false,
      sessionCache,
      organizationKey,
    } = options;

    const resolvedOrganizationKey = normalizeCacheSegment(
      organizationKey?.trim() || connection.serverUrl || 'default',
    );

    // Get the core API
    const coreApi = await connection.getCoreApi();

    // Get the project information with capabilities included so processTemplate is populated
    const project = await coreApi.getProject(projectId, true);

    if (!project) {
      throw new AzureDevOpsResourceNotFoundError(
        `Project '${projectId}' not found`,
      );
    }

    // Initialize the result with the project information and ensure required properties
    const result: ProjectDetails = {
      ...project,
      // Ensure capabilities is always defined
      capabilities: project.capabilities || {
        versioncontrol: { sourceControlType: 'Git' },
        processTemplate: { templateName: 'Unknown', templateTypeId: 'unknown' },
      },
    };

    const fetchTeams = async (): Promise<WebApiTeam[]> => {
      let expandIdentityParam: boolean | undefined;
      if (expandTeamIdentity) {
        const expandKey = buildExpandIdentityCacheKey(
          resolvedOrganizationKey,
          projectId,
        );
        const cachedExpand = readCachedValue(
          sessionCache,
          expandKey,
          (value): value is boolean => typeof value === 'boolean',
        );
        if (cachedExpand !== undefined) {
          expandIdentityParam = cachedExpand ? true : undefined;
        } else {
          expandIdentityParam = await resolveExpandIdentityParam(
            coreApi,
            expandTeamIdentity,
            PROJECT_TEAMS_LOCATION_ID,
          );
          writeCachedValue(
            sessionCache,
            expandKey,
            expandIdentityParam === true,
          );
        }
      }

      const teams = await coreApi.getTeams(
        projectId,
        undefined,
        undefined,
        undefined,
        expandIdentityParam,
      );
      return teams ?? [];
    };

    const fetchProcess = async (): Promise<ProcessInfo> => {
      // Get the process template ID from the project capabilities
      const processTemplateId =
        project.capabilities?.processTemplate?.templateTypeId || 'unknown';

      // Create the process info object directly
      const processInfo: ProcessInfo = {
        id: processTemplateId,
        name: project.capabilities?.processTemplate?.templateName || 'Unknown',
        description: 'Process template for the project',
        isDefault: true,
        type: 'system',
      };

      // If work item types are requested, get them
      if (includeWorkItemTypes) {
        let workItemTrackingApiPromise:
          | Promise<IWorkItemTrackingApi>
          | undefined;
        const getWorkItemTrackingApi = (): Promise<IWorkItemTrackingApi> => {
          if (!workItemTrackingApiPromise) {
            workItemTrackingApiPromise = connection.getWorkItemTrackingApi();
          }
          return workItemTrackingApiPromise;
        };

        const workItemTypesCacheKey = buildWorkItemTypesCacheKey(
          resolvedOrganizationKey,
          projectId,
        );
        const cachedWorkItemTypes = readCachedValue(
          sessionCache,
          workItemTypesCacheKey,
          (value): value is CachedWorkItemTypeSummary[] =>
            Array.isArray(value) && value.every(isCachedWorkItemTypeSummary),
        );

        let workItemTypeSummaries: CachedWorkItemTypeSummary[];
        if (cachedWorkItemTypes) {
          workItemTypeSummaries =
            cloneWorkItemTypeSummaries(cachedWorkItemTypes);
        } else {
          const workItemTrackingApi = await getWorkItemTrackingApi();
          const workItemTypes =
            await workItemTrackingApi.getWorkItemTypes(projectId);
          workItemTypeSummaries = cloneWorkItemTypeSummaries(workItemTypes);
          writeCachedValue(
            sessionCache,
            workItemTypesCacheKey,
            cloneWorkItemTypeSummaries(workItemTypeSummaries),
          );
        }

        // Map the work item types to our format
        const processWorkItemTypes: WorkItemTypeInfo[] =
          workItemTypeSummaries.map((wit) => {
            // Create the work item type info object
            const workItemTypeInfo: WorkItemTypeInfo = {
              name: wit.name || 'Unknown',
              referenceName:
                wit.referenceName || `System.Unknown.${Date.now()}`,
              description: wit.description,
              isDisabled: false,
              states: [
                { name: 'New', stateCategory: 'Proposed' },
                { name: 'Active', stateCategory: 'InProgress' },
                { name: 'Resolved', stateCategory: 'InProgress' },
                { name: 'Closed', stateCategory: 'Completed' },
              ],
            };

            // If fields are requested, don't add fields here - we'll add them after fetching from API
            return workItemTypeInfo;
          });

        // If fields are requested, get the field definitions from the API
        if (includeFields) {
          try {
            await mapWithConcurrency(processWorkItemTypes, 6, async (wit) => {
              const fieldsCacheKey = buildWorkItemTypeFieldsCacheKey(
                resolvedOrganizationKey,
                projectId,
                wit.name,
              );
              const cachedFields = readCachedValue(
                sessionCache,
                fieldsCacheKey,
                (value): value is WorkItemTypeFieldInfo[] =>
                  Array.isArray(value) && value.every(isWorkItemTypeFieldInfo),
              );
              if (cachedFields) {
                wit.fields = cloneWorkItemTypeFields(cachedFields);
                return;
              }

              try {
                const workItemTrackingApi = await getWorkItemTrackingApi();
                const typeSpecificFields =
                  await workItemTrackingApi.getWorkItemTypeFieldsWithReferences(
                    projectId,
                    wit.name,
                  );

                const mappedFields: WorkItemTypeFieldInfo[] =
                  typeSpecificFields.map((field: WorkItemTypeField) => ({
                    name: field.name || 'Unknown',
                    referenceName: field.referenceName || 'Unknown',
                    type: field.type?.toString().toLowerCase() || 'string',
                    required: field.isRequired || false,
                    isIdentity: field.isIdentity || false,
                    isPicklist: field.isPicklist || false,
                    description: field.description,
                  }));

                writeCachedValue(
                  sessionCache,
                  fieldsCacheKey,
                  cloneWorkItemTypeFields(mappedFields),
                );
                wit.fields = mappedFields;
              } catch (typeFieldError) {
                logError(
                  `Error fetching fields for work item type ${wit.name}: ${
                    typeFieldError instanceof Error
                      ? typeFieldError.message
                      : String(typeFieldError)
                  }`,
                );
                wit.fields = createFallbackFields();
              }
            });
          } catch (fieldError) {
            logError(
              `Error in field processing: ${
                fieldError instanceof Error
                  ? fieldError.message
                  : String(fieldError)
              }`,
            );

            processWorkItemTypes.forEach((wit) => {
              wit.fields = createFallbackFields();
            });
          }
        }

        processInfo.workItemTypes = processWorkItemTypes;

        // Add hierarchy information if available
        // This is a simplified version - in a real implementation, you would
        // need to get the backlog configuration and map it to the work item types
        processInfo.hierarchyInfo = {
          portfolioBacklogs: [
            {
              name: 'Epics',
              workItemTypes: processWorkItemTypes
                .filter(
                  (wit: WorkItemTypeInfo) => wit.name.toLowerCase() === 'epic',
                )
                .map((wit: WorkItemTypeInfo) => wit.name),
            },
            {
              name: 'Features',
              workItemTypes: processWorkItemTypes
                .filter(
                  (wit: WorkItemTypeInfo) =>
                    wit.name.toLowerCase() === 'feature',
                )
                .map((wit: WorkItemTypeInfo) => wit.name),
            },
          ],
          requirementBacklog: {
            name: 'Stories',
            workItemTypes: processWorkItemTypes
              .filter(
                (wit: WorkItemTypeInfo) =>
                  wit.name.toLowerCase() === 'user story' ||
                  wit.name.toLowerCase() === 'bug',
              )
              .map((wit: WorkItemTypeInfo) => wit.name),
          },
          taskBacklog: {
            name: 'Tasks',
            workItemTypes: processWorkItemTypes
              .filter(
                (wit: WorkItemTypeInfo) => wit.name.toLowerCase() === 'task',
              )
              .map((wit: WorkItemTypeInfo) => wit.name),
          },
        };
      }

      return processInfo;
    };

    const [teams, processInfo] = await Promise.all([
      includeTeams ? fetchTeams() : Promise.resolve(undefined),
      includeProcess ? fetchProcess() : Promise.resolve(undefined),
    ]);

    if (teams !== undefined) {
      result.teams = teams;
    }

    if (processInfo !== undefined) {
      result.process = processInfo;
    }

    return result;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    throw new Error(
      `Failed to get project details: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
