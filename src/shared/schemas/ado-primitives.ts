import { z } from 'zod';
import {
  normalizeGitBranchName,
  normalizeGitFullRef,
  normalizeGitRepoPath,
  normalizeWikiPagePath,
  parseGitRepoPath,
} from '../domain/ado-identifiers.ts';

export interface GitRepoPathSchemaOptions {
  readonly preserveTrailingSlash?: boolean;
}

/**
 * Zod schema for a required Azure DevOps Git repository path.
 * Normalizes whitespace, backslashes, repeated slashes, and leading `/`,
 * and strips trailing `/` unless `preserveTrailingSlash` is set.
 */
export function gitRepoPathSchema(options?: GitRepoPathSchemaOptions) {
  return z
    .string()
    .trim()
    .min(1, 'Path must not be empty')
    .transform((value) => {
      if (options?.preserveTrailingSlash) {
        const parsed = parseGitRepoPath(value);
        return parsed.hasTrailingSlash ? `${parsed.path}/` : parsed.path;
      }
      return normalizeGitRepoPath(value);
    });
}

/**
 * Zod schema for an optional Azure DevOps Git repository path.
 */
export function optionalGitRepoPathSchema(options?: GitRepoPathSchemaOptions) {
  return gitRepoPathSchema(options).optional();
}

/**
 * Zod schema for a required bare Git branch name (without `refs/heads/`).
 * Rejects empty strings and prefix-only strings such as `refs/heads/` or `heads/`.
 */
export function gitBranchNameSchema() {
  return z
    .string()
    .trim()
    .min(1, 'Branch name must not be empty')
    .transform((value, ctx) => {
      const normalized = normalizeGitBranchName(value);
      if (normalized.length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'Branch name must not be empty',
        });
        return z.NEVER;
      }
      return normalized;
    });
}

/**
 * Zod schema for an optional bare Git branch name (without `refs/heads/`).
 */
export function optionalGitBranchNameSchema() {
  return gitBranchNameSchema().optional();
}

/**
 * Zod schema for a required fully-qualified Git ref (`refs/heads/...`,
 * `refs/tags/...`, `refs/pull/...`). Normalizes bare branch names such as
 * `main` to `refs/heads/main` and rejects empty or prefix-only refs.
 */
export function gitFullRefSchema() {
  return z
    .string()
    .trim()
    .min(1, 'Git ref must not be empty')
    .transform((value, ctx) => {
      const normalized = normalizeGitFullRef(value);
      if (/^refs\/(?:heads\/)?$/i.test(normalized)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Git ref must include a non-empty ref name',
        });
        return z.NEVER;
      }
      return normalized;
    });
}

/**
 * Zod schema for an optional fully-qualified Git ref (`refs/...`).
 */
export function optionalGitFullRefSchema() {
  return gitFullRefSchema().optional();
}

/**
 * Zod schema for a required Azure DevOps Wiki page path.
 */
export function wikiPagePathSchema() {
  return z
    .string()
    .trim()
    .min(1, 'Wiki page path must not be empty')
    .transform((value) => normalizeWikiPagePath(value));
}

/**
 * Zod schema for an optional Azure DevOps Wiki page path.
 */
export function optionalWikiPagePathSchema() {
  return wikiPagePathSchema().optional();
}
