import { matchesGlob as posixMatchesGlob } from 'node:path/posix';

/**
 * Zero-dependency glob matcher backed by Node.js 22 native path.posix.matchesGlob.
 * Supports `*`, `?`, `**`, `[abc]`, `{a,b}`, leading negation (`!pattern`),
 * and ignores dotfiles unless the pattern explicitly starts with `.` (matching minimatch defaults).
 */
export function matchesGlob(value: string, pattern: string): boolean {
  if (pattern === '') {
    return value === '';
  }

  let negated = false;
  let effectivePattern = pattern;
  while (effectivePattern.startsWith('!')) {
    negated = !negated;
    effectivePattern = effectivePattern.slice(1);
  }

  if (effectivePattern === '') {
    return negated ? value !== '' : value === '';
  }

  const matched = posixMatchesGlob(value, effectivePattern);
  return negated ? !matched : matched;
}

/**
 * Pre-process a glob pattern once for repeated matching inside loops.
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
