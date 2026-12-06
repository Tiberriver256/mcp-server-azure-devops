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
  stateFilter?: ProjectStateFilter;
  top?: number;
  skip?: number;
  continuationToken?: number;
}

/**
 * Options for listing teams
 */
export interface ListTeamsOptions {
  projectId?: string;
  allProjects?: boolean;
  mine?: boolean;
  top?: number;
  skip?: number;
  expandIdentity?: boolean;
}

// Re-export TeamProject and WebApiTeam types for convenience
export type { TeamProject, WebApiTeam };
