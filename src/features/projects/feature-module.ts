import { createLazyLoader } from '../../shared/lazy-load.ts';
import {
  defineTool,
  jsonToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import {
  GetProjectDetailsSchema,
  GetProjectSchema,
  ListProjectsSchema,
  ListTeamsSchema,
} from './schemas.ts';
import {
  GetProjectDetailsOutputSchema,
  GetProjectOutputSchema,
  ListProjectsOutputSchema,
  ListTeamsOutputSchema,
} from './output-schemas.ts';

const loadGetProject = createLazyLoader(
  './features/projects/get-project/feature.js',
  () => import('./get-project/feature.ts'),
);
const loadGetProjectDetails = createLazyLoader(
  './features/projects/get-project-details/feature.js',
  () => import('./get-project-details/feature.ts'),
);
const loadListProjects = createLazyLoader(
  './features/projects/list-projects/feature.js',
  () => import('./list-projects/feature.ts'),
);
const loadListTeams = createLazyLoader(
  './features/projects/list-teams/feature.js',
  () => import('./list-teams/feature.ts'),
);

export const projectsFeature: FeatureModule = {
  toolset: 'projects',
  tools: [
    defineTool({
      name: 'list_projects',
      description: 'List all projects in an organization',
      schema: ListProjectsSchema,
      outputSchema: ListProjectsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listProjects }, connection] = await Promise.all([
          loadListProjects(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await listProjects(connection, {
          stateFilter: args.stateFilter,
          top: args.top,
          skip: args.skip,
          continuationToken: args.continuationToken,
        });
        return jsonToolResult({ items: result, count: result.length }, result);
      },
    }),
    defineTool({
      name: 'get_project',
      description:
        'Get core metadata for a specific project (use get_project_details for process templates, work item types, fields, and teams)',
      schema: GetProjectSchema,
      outputSchema: GetProjectOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getProject }, connection] = await Promise.all([
          loadGetProject(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await getProject(
          connection,
          ctx.resolveProjectId(args.projectId),
        );
      },
    }),
    defineTool({
      name: 'get_project_details',
      description:
        'Get comprehensive details of a project including process, work item types, and teams',
      schema: GetProjectDetailsSchema,
      outputSchema: GetProjectDetailsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getProjectDetails }, connection] = await Promise.all([
          loadGetProjectDetails(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await getProjectDetails(
          connection,
          {
            projectId: ctx.resolveProjectId(args.projectId),
            includeProcess: args.includeProcess,
            includeWorkItemTypes: args.includeWorkItemTypes,
            includeFields: args.includeFields,
            includeTeams: args.includeTeams,
            expandTeamIdentity: args.expandTeamIdentity,
          },
          { signal: ctx.signal },
        );
      },
    }),
    defineTool({
      name: 'list_teams',
      description:
        'List teams in a project or across all projects in the organization/collection',
      schema: ListTeamsSchema,
      outputSchema: ListTeamsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listTeams }, connection] = await Promise.all([
          loadListTeams(),
          ctx.getWebApi(args.organizationId),
        ]);
        const resolvedProjectId = args.allProjects
          ? undefined
          : ctx.resolveOptionalProjectId(args.projectId);
        const result = await listTeams(connection, {
          projectId: resolvedProjectId,
          allProjects: args.allProjects,
          mine: args.mine,
          top: args.top,
          skip: args.skip,
          expandIdentity: args.expandIdentity,
        });
        return jsonToolResult({ items: result, count: result.length }, result);
      },
    }),
  ],
};
