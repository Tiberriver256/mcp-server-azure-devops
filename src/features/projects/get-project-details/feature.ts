import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsError,
} from '../../../shared/errors/index.ts';
import { logError } from '../../../shared/logging.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../../shared/utils/concurrency.ts';
import {
  PROJECT_TEAMS_LOCATION_ID,
  resolveExpandIdentityParam,
} from '../list-teams/feature.ts';
import type {
  TeamProject,
  WebApiTeam,
} from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type {
  FieldType,
  WorkItemField,
  WorkItemType,
  WorkItemTypeFieldInstance,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';

// Type for work item type field with additional properties from either
// embedded fieldInstances/fields or getWorkItemTypeFieldsWithReferences
interface WorkItemTypeField extends WorkItemField {
  alwaysRequired?: boolean;
  isRequired?: boolean;
  isIdentity?: boolean;
  isPicklist?: boolean;
  helpText?: string;
}

const FIELD_TYPE_NAMES: Record<number, string> = {
  0: 'string',
  1: 'integer',
  2: 'datetime',
  3: 'plaintext',
  4: 'html',
  5: 'treepath',
  6: 'history',
  7: 'double',
  8: 'guid',
  9: 'boolean',
  10: 'identity',
  11: 'pickliststring',
  12: 'picklistinteger',
  13: 'picklistdouble',
};

function normalizeFieldType(
  rawType: FieldType | number | string | undefined,
): string {
  if (typeof rawType === 'number') {
    return FIELD_TYPE_NAMES[rawType] ?? 'string';
  }
  if (typeof rawType === 'string') {
    const trimmed = rawType.trim();
    return trimmed ? trimmed.toLowerCase() : 'string';
  }
  return 'string';
}

function getEmbeddedFields(
  wit: WorkItemType,
): WorkItemTypeFieldInstance[] | undefined {
  if (Array.isArray(wit.fieldInstances) && wit.fieldInstances.length > 0) {
    return wit.fieldInstances;
  }
  if (Array.isArray(wit.fields) && wit.fields.length > 0) {
    return wit.fields;
  }
  return undefined;
}

function mapWorkItemTypeField(
  field: WorkItemTypeField,
  definition?: WorkItemField,
): NonNullable<WorkItemTypeInfo['fields']>[number] {
  return {
    name: field.name || definition?.name || 'Unknown',
    referenceName:
      field.referenceName || definition?.referenceName || 'Unknown',
    type: normalizeFieldType(definition?.type ?? field.type),
    required: field.alwaysRequired ?? field.isRequired ?? false,
    isIdentity: definition?.isIdentity ?? field.isIdentity ?? false,
    isPicklist: definition?.isPicklist ?? field.isPicklist ?? false,
    description: definition?.description ?? field.description ?? field.helpText,
  };
}

/**
 * Options for getting project details
 */
export interface GetProjectDetailsOptions {
  projectId: string;
  includeProcess?: boolean | undefined;
  includeWorkItemTypes?: boolean | undefined;
  includeFields?: boolean | undefined;
  includeTeams?: boolean | undefined;
  expandTeamIdentity?: boolean | undefined;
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

/**
 * Work item type information with states and fields
 */
interface WorkItemTypeInfo {
  name: string;
  referenceName: string;
  description?: string | undefined;
  isDisabled: boolean;
  states?: {
    name: string;
    color?: string;
    stateCategory: string;
  }[];
  fields?: {
    name: string;
    referenceName: string;
    type: string;
    required?: boolean;
    isIdentity?: boolean;
    isPicklist?: boolean;
    description?: string | undefined;
  }[];
}

/**
 * Project details response
 */
interface ProjectDetails extends TeamProject {
  process?: ProcessInfo;
  teams?: WebApiTeam[];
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
  execution?: { readonly signal?: AbortSignal | undefined },
): Promise<ProjectDetails> {
  try {
    throwIfAborted(execution?.signal);
    const {
      projectId,
      includeProcess = false,
      includeWorkItemTypes = false,
      includeFields = false,
      includeTeams = false,
      expandTeamIdentity = false,
    } = options;

    // Get the core API
    const coreApi = await connection.getCoreApi();
    throwIfAborted(execution?.signal);

    // Get the project information with capabilities included so processTemplate is populated
    const project = await coreApi.getProject(projectId, true);
    throwIfAborted(execution?.signal);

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

    // Run requested independent branches concurrently after project validation
    const teamsPromise = includeTeams
      ? (async (): Promise<WebApiTeam[]> => {
          const expandIdentityParam = await resolveExpandIdentityParam(
            coreApi,
            expandTeamIdentity,
            PROJECT_TEAMS_LOCATION_ID,
          );
          const teams = await coreApi.getTeams(
            projectId,
            undefined,
            undefined,
            undefined,
            expandIdentityParam,
          );
          return teams ?? [];
        })()
      : Promise.resolve(undefined);

    const workItemTrackingPromise =
      includeProcess && includeWorkItemTypes
        ? (async () => {
            const workItemTrackingApi =
              await connection.getWorkItemTrackingApi();
            const workItemTypesPromise =
              workItemTrackingApi.getWorkItemTypes(projectId);
            const fieldDefinitionsPromise =
              includeFields &&
              typeof workItemTrackingApi.getFields === 'function'
                ? workItemTrackingApi
                    .getFields(projectId)
                    .catch((error: unknown) => {
                      if (execution?.signal?.aborted) {
                        throw error;
                      }
                      logError(
                        `Error fetching project field definitions: ${
                          error instanceof Error ? error.message : String(error)
                        }`,
                      );
                      return undefined;
                    })
                : Promise.resolve(undefined);

            const [workItemTypes, fieldDefinitions] = await Promise.all([
              workItemTypesPromise,
              fieldDefinitionsPromise,
            ]);
            throwIfAborted(execution?.signal);

            return {
              workItemTrackingApi,
              workItemTypes: workItemTypes ?? [],
              fieldDefinitions,
            };
          })()
        : Promise.resolve(undefined);

    const [teams, workItemTrackingData] = await Promise.all([
      teamsPromise,
      workItemTrackingPromise,
    ]);
    throwIfAborted(execution?.signal);

    if (includeTeams) {
      result.teams = teams ?? [];
    }

    // If process information is requested, get it
    if (includeProcess) {
      // Get the process template ID from the project capabilities
      const processTemplateId =
        project.capabilities?.['processTemplate']?.['templateTypeId'] ||
        'unknown';

      // Always create a process object, even if we don't have a template ID
      // In a real implementation, we would use the Process API
      // Since it's not directly available in the WebApi type, we'll simulate it
      // This is a simplified version for the implementation
      // In a real implementation, you would need to use the appropriate API

      // Create the process info object directly
      const processInfo: ProcessInfo = {
        id: processTemplateId,
        name:
          project.capabilities?.['processTemplate']?.['templateName'] ||
          'Unknown',
        description: 'Process template for the project',
        isDefault: true,
        type: 'system',
      };

      // If work item types are requested, populate them from the fetched data
      if (includeWorkItemTypes && workItemTrackingData) {
        const { workItemTrackingApi, workItemTypes, fieldDefinitions } =
          workItemTrackingData;

        // Build case-insensitive lookup map of project-wide field definitions
        const fieldDefinitionsByRef = new Map<string, WorkItemField>();
        if (includeFields && Array.isArray(fieldDefinitions)) {
          for (const def of fieldDefinitions) {
            const refName = def.referenceName?.trim();
            if (refName) {
              fieldDefinitionsByRef.set(refName.toLowerCase(), def);
            }
          }
        }

        const typesNeedingFallback: WorkItemTypeInfo[] = [];

        // Map the work item types to our format
        const processWorkItemTypes: WorkItemTypeInfo[] = workItemTypes.map(
          (wit) => {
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

            if (includeFields) {
              const embeddedFields = getEmbeddedFields(wit);
              if (embeddedFields) {
                workItemTypeInfo.fields = embeddedFields.map((field) => {
                  const refKey = field.referenceName?.trim().toLowerCase();
                  const definition = refKey
                    ? fieldDefinitionsByRef.get(refKey)
                    : undefined;
                  return mapWorkItemTypeField(field, definition);
                });
              } else {
                typesNeedingFallback.push(workItemTypeInfo);
              }
            }

            return workItemTypeInfo;
          },
        );

        // Fall back to per-type field lookups only for types missing embedded fields
        if (includeFields && typesNeedingFallback.length > 0) {
          const fallbackFields = [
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

          try {
            throwIfAborted(execution?.signal);
            await mapWithConcurrency(typesNeedingFallback, 6, async (wit) => {
              throwIfAborted(execution?.signal);
              try {
                const typeSpecificFields =
                  await workItemTrackingApi.getWorkItemTypeFieldsWithReferences(
                    projectId,
                    wit.name,
                  );

                wit.fields = (typeSpecificFields ?? []).map((field) => {
                  const typedField = field as WorkItemTypeField;
                  const refKey = typedField.referenceName?.trim().toLowerCase();
                  const definition = refKey
                    ? fieldDefinitionsByRef.get(refKey)
                    : undefined;
                  return mapWorkItemTypeField(typedField, definition);
                });
              } catch (typeFieldError) {
                if (execution?.signal?.aborted) {
                  throw typeFieldError;
                }
                logError(
                  `Error fetching fields for work item type ${wit.name}: ${
                    typeFieldError instanceof Error
                      ? typeFieldError.message
                      : String(typeFieldError)
                  }`,
                );
                wit.fields = fallbackFields.map((field) => ({ ...field }));
              }
            });
          } catch (fieldError) {
            if (execution?.signal?.aborted) {
              throw fieldError;
            }
            logError(
              `Error in field processing: ${
                fieldError instanceof Error
                  ? fieldError.message
                  : String(fieldError)
              }`,
            );

            typesNeedingFallback.forEach((wit) => {
              wit.fields = fallbackFields.map((field) => ({ ...field }));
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

      // Always set the process on the result
      result.process = processInfo;
    }

    return result;
  } catch (error) {
    if (error instanceof AzureDevOpsError || execution?.signal?.aborted) {
      throw error;
    }
    throw new Error(
      `Failed to get project details: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
