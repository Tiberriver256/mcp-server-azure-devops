import type {
  TeamProject,
  WebApiTeam,
} from 'azure-devops-node-api/interfaces/CoreInterfaces.js';

export type ProjectStateFilter =
  | 'all'
  | 'wellFormed'
  | 'createPending'
  | 'deleting'
  | 'new'
  | 'unchanged'
  | 'deleted';

/**
 * Options for listing projects
 */
export interface ListProjectsOptions {
  stateFilter?: ProjectStateFilter | undefined;
  top?: number | undefined;
  skip?: number | undefined;
  continuationToken?: number | undefined;
}

/**
 * Options for listing teams
 */
export interface ListTeamsOptions {
  projectId?: string | undefined;
  allProjects?: boolean | undefined;
  mine?: boolean | undefined;
  top?: number | undefined;
  skip?: number | undefined;
  expandIdentity?: boolean | undefined;
}

// Re-export TeamProject and WebApiTeam types for convenience
export type { TeamProject, WebApiTeam };
