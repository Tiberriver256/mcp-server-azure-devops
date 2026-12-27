import { createLazyLoader } from '../../shared/lazy-load.ts';
import {
  defineTool,
  jsonToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import { ListOrganizationsSchema } from './schemas.ts';
import { ListOrganizationsOutputSchema } from './output-schemas.ts';

const loadListOrganizations = createLazyLoader(
  './features/organizations/list-organizations/feature.js',
  () => import('./list-organizations/feature.ts'),
);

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
        const { listOrganizations } = await loadListOrganizations();
        const result = await listOrganizations(ctx);
        return jsonToolResult({ items: result, count: result.length }, result);
      },
    }),
  ],
};
