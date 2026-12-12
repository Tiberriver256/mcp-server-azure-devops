export {
  AZURE_DEVOPS_RESOURCE_ID,
  AuthenticationMethod,
  classifyConnectionError,
  createAuthClient,
  createAuthProvider,
  createBasicAuthHeader,
  formatOrgUrlForLog,
  isCredentialAuthFailure,
  isLocationLookupFailure,
  normalizeAuthMethod,
} from './auth-factory.ts';
export type {
  AuthConfig,
  AuthProvider,
  TokenCredentialLike,
} from './auth-factory.ts';
export {
  buildEntraOboProtectedResourceConfig,
  createEntraRequestAuthenticator,
  createEntraUserTokenVerifier,
  createOboCredentialFactory,
  extractBearerToken,
  mapOboFailure,
  resolveEntraOboOptions,
} from './entra-obo.ts';
export type {
  EntraOboOptions,
  EntraRequestAuthResult,
  VerifiedEntraUser,
} from './entra-obo.ts';
