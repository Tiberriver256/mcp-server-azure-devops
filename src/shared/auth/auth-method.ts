import { logWarn } from '../logging.ts';

/**
 * Authentication methods supported by the Azure DevOps client
 */
export const AuthenticationMethod = {
  /**
   * Personal Access Token authentication
   */
  PersonalAccessToken: 'pat',

  /**
   * Azure Identity authentication (scoped ChainedTokenCredential)
   */
  AzureIdentity: 'azure-identity',

  /**
   * Azure CLI authentication (AzureCliCredential)
   */
  AzureCli: 'azure-cli',

  /**
   * Entra ID on-behalf-of: the caller's own token is exchanged per request
   * (HTTP transport only), so Azure DevOps sees the signed-in end user.
   */
  EntraObo: 'entra-obo',
} as const;

export type AuthenticationMethod =
  (typeof AuthenticationMethod)[keyof typeof AuthenticationMethod];

/**
 * Normalize an auth method string case-insensitively to AuthenticationMethod.
 */
export function normalizeAuthMethod(
  authMethodStr?: string,
): AuthenticationMethod {
  if (!authMethodStr) {
    return AuthenticationMethod.AzureIdentity;
  }

  const normalized = authMethodStr.trim().toLowerCase();
  if (normalized === AuthenticationMethod.PersonalAccessToken.toLowerCase()) {
    return AuthenticationMethod.PersonalAccessToken;
  }
  if (normalized === AuthenticationMethod.AzureIdentity.toLowerCase()) {
    return AuthenticationMethod.AzureIdentity;
  }
  if (normalized === AuthenticationMethod.AzureCli.toLowerCase()) {
    return AuthenticationMethod.AzureCli;
  }
  if (normalized === AuthenticationMethod.EntraObo.toLowerCase()) {
    return AuthenticationMethod.EntraObo;
  }

  logWarn(
    `Unrecognized auth method '${authMethodStr}'. Using default (${AuthenticationMethod.AzureIdentity}).`,
  );
  return AuthenticationMethod.AzureIdentity;
}
