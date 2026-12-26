import { matchesGlob as posixMatchesGlob } from 'node:path/posix';

/**
 * Zero-dependency glob matcher backed by Node.js native path.posix.matchesGlob.
 * Supports `*`, `?`, `**`, `[abc]`, `{a,b}`, leading negation (`!pattern`),
 * and ignores dotfiles unless the pattern explicitly starts with `.` (matching minimatch defaults).
 * Pre-processes a glob pattern once for repeated matching inside loops.
 */
export function compileGlobMatcher(
  pattern: string,
): (value: string) => boolean {
  if (pattern === '') {
    return (value: string) => value === '';
  }

  let negated = false;
  let effectivePattern = pattern;
  while (effectivePattern.startsWith('!')) {
    negated = !negated;
    effectivePattern = effectivePattern.slice(1);
  }

  if (effectivePattern === '') {
    return negated
      ? (value: string) => value !== ''
      : (value: string) => value === '';
  }

  return negated
    ? (value: string) => !posixMatchesGlob(value, effectivePattern)
    : (value: string) => posixMatchesGlob(value, effectivePattern);
}
