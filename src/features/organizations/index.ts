export * from './schemas.ts';
export * from './output-schemas.ts';
export * from './types.ts';
export { listOrganizations } from './list-organizations/feature.ts';

import {
  defineTool,
  jsonToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import { ListOrganizationsSchema } from './schemas.ts';
import { ListOrganizationsOutputSchema } from './output-schemas.ts';
import { listOrganizations } from './list-organizations/feature.ts';

export const organizationsFeature: FeatureModule = {
  toolset: 'organizations',
  tools: [
    defineTool({
      name: 'list_organizations',
      description:
        'List all Azure DevOps organizations accessible to the current authentication',
      schema: ListOrganizationsSchema,
      outputSchema: ListOrganizationsOutputSchema,
      readOnly: true,
      handler: async (ctx) => {
        const result = await listOrganizations(ctx);
        return jsonToolResult({ items: result, count: result.length }, result);
      },
    }),
  ],
};
