import type {
  WorkItem,
  WorkItemLink,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';

export type IterationTimeFrame = 'past' | 'current' | 'future';

export interface ListIterationsOptions {
  projectId: string;
  path?: string | undefined;
  depth?: number | undefined;
}

export interface IterationNodeAttributes {
  startDate?: string;
  finishDate?: string;
}

export interface IterationNode {
  id?: number;
  identifier?: string;
  name?: string;
  structureType?: string;
  path?: string;
  hasChildren: boolean;
  attributes?: IterationNodeAttributes;
  children?: IterationNode[];
  url?: string;
}

export interface ListTeamIterationsOptions {
  projectId: string;
  teamId?: string | undefined;
  timeframe?: IterationTimeFrame | undefined;
}

export interface TeamIterationAttributes {
  startDate?: string;
  finishDate?: string;
  timeFrame?: IterationTimeFrame;
}

export interface TeamIteration {
  id?: string;
  name?: string;
  path?: string;
  attributes?: TeamIterationAttributes;
  url?: string;
}

export interface GetTeamSettingsOptions {
  projectId: string;
  teamId?: string | undefined;
  includeAreaPaths?: boolean | undefined;
}

export interface TeamSettingsIterationRef {
  id?: string;
  name?: string;
  path?: string;
  url?: string;
}

export interface TeamAreaPathValue {
  value?: string | undefined;
  includeChildren?: boolean | undefined;
}

export interface TeamAreaPaths {
  field?: {
    referenceName?: string | undefined;
    url?: string | undefined;
  };
  defaultValue?: string | undefined;
  values: TeamAreaPathValue[];
  url?: string | undefined;
}

export interface TeamSettingsResult {
  backlogIteration?: TeamSettingsIterationRef;
  defaultIteration?: TeamSettingsIterationRef;
  defaultIterationMacro?: string;
  backlogVisibilities?: Record<string, boolean>;
  bugsBehavior?: string;
  workingDays?: string[];
  url?: string;
  areaPaths?: TeamAreaPaths;
}

export interface GetIterationWorkItemsOptions {
  projectId: string;
  teamId?: string | undefined;
  iterationId: string;
  includeWorkItemDetails?: boolean | undefined;
  fields?: string[] | undefined;
}

export interface IterationWorkItemsResult {
  iterationId: string;
  projectId: string;
  teamId?: string;
  count: number;
  workItemIds: number[];
  workItemRelations: WorkItemLink[];
  workItems?: WorkItem[];
  url?: string;
}
