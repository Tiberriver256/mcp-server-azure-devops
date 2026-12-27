import { createLazyLoader } from '../../shared/lazy-load.ts';
import { defineTool } from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import { GetMeSchema } from './schemas.ts';
import { GetMeOutputSchema } from './output-schemas.ts';

const loadGetMe = createLazyLoader(
  './features/users/get-me/feature.js',
  () => import('./get-me/feature.ts'),
);

export const usersFeature: FeatureModule = {
  toolset: 'users',
  tools: [
    defineTool({
      name: 'get_me',
      description:
        'Get details of the authenticated user (id, displayName, email)',
      schema: GetMeSchema,
      outputSchema: GetMeOutputSchema,
      readOnly: true,
      handler: async (ctx) => {
        const { getMe } = await loadGetMe();
        return await getMe(ctx);
      },
    }),
  ],
};
