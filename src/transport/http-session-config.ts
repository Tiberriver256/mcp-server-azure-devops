import { AuthenticationMethod } from '../shared/auth/auth-factory.ts';
import type { AzureDevOpsConfig } from '../shared/types/index.ts';
import type { HttpServerFactoryOverrides } from './http.ts';

/**
 * Tools that must not run under per-user (entra-obo) auth: the event tools read
 * a buffer fed by shared webhooks/polling, which is not scoped to the caller.
 */
export const ENTRA_OBO_DISABLED_TOOLS = ['list_event_types', 'poll_events'];

export function shouldRequirePerRequestPat(
  config: AzureDevOpsConfig,
  allowPerRequestPat: boolean,
): boolean {
  return (
    allowPerRequestPat &&
    config.authMethod === AuthenticationMethod.PersonalAccessToken &&
    !(
      typeof config.personalAccessToken === 'string' &&
      config.personalAccessToken.trim().length > 0
    )
  );
}

export function buildStartupProbeConfig(
  config: AzureDevOpsConfig,
  allowPerRequestPat: boolean,
): AzureDevOpsConfig {
  if (shouldRequirePerRequestPat(config, allowPerRequestPat)) {
    return {
      ...config,
      personalAccessToken: 'per-request-pat-startup-probe-placeholder',
    };
  }
  return config;
}

export function buildEffectiveHttpSessionConfig(
  config: AzureDevOpsConfig,
  overrides: Pick<
    HttpServerFactoryOverrides,
    'personalAccessToken' | 'disabledTools' | 'supportsTasks'
  >,
): AzureDevOpsConfig {
  const mergedDisabled = Array.from(
    new Set([...(config.disabledTools ?? []), ...overrides.disabledTools]),
  );
  return {
    ...config,
    transport: 'http',
    ...(overrides.supportsTasks !== undefined
      ? { supportsTasks: overrides.supportsTasks }
      : {}),
    ...(overrides.personalAccessToken
      ? {
          authMethod: AuthenticationMethod.PersonalAccessToken,
          personalAccessToken: overrides.personalAccessToken,
        }
      : {}),
    disabledTools: mergedDisabled,
  };
}
