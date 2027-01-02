import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  normalizeAdoFolderPath,
  normalizeGitBranchName,
  normalizeGitBranchPrefix,
  normalizeGitFullRef,
  normalizeGitRepoPath,
  normalizeWikiPagePath,
} from './ado-identifiers.ts';

function oracleSlashPath(raw?: string): string {
  const parts = (raw ?? '')
    .trim()
    .replace(/[\s/\\]+$/, '')
    .split(/[/\\]+/)
    .filter((segment) => segment.length > 0);
  return parts.length === 0 ? '/' : `/${parts.join('/')}`;
}

function oracleFolderPath(raw?: string): string {
  const parts = (raw ?? '')
    .trim()
    .replace(/[\s/\\]+$/, '')
    .split(/[/\\]+/)
    .filter((segment) => segment.length > 0);
  return parts.length === 0 ? '\\' : `\\${parts.join('\\')}`;
}

function oracleBranchName(raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('refs/heads/')) {
    return trimmed.slice('refs/heads/'.length);
  }
  if (lower.startsWith('heads/')) {
    return trimmed.slice('heads/'.length);
  }
  return trimmed;
}

function oracleFullRef(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  const slashParts = trimmed.split(/[/\\]+/);
  let start = 0;
  while (start < slashParts.length && slashParts[start] === '') {
    start += 1;
  }
  const rest = slashParts.slice(start).join('/');
  if (!rest) {
    return 'refs/heads/';
  }
  const lower = rest.toLowerCase();
  if (lower.startsWith('refs/heads/')) {
    return `refs/heads/${rest.slice('refs/heads/'.length)}`;
  }
  if (lower.startsWith('refs/')) {
    return `refs/${rest.slice('refs/'.length)}`;
  }
  if (lower.startsWith('heads/')) {
    return `refs/heads/${rest.slice('heads/'.length)}`;
  }
  return `refs/heads/${rest}`;
}

function oracleBranchPrefix(raw?: string): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return 'heads/';
  }
  const slashParts = trimmed.split(/[/\\]+/);
  let start = 0;
  while (start < slashParts.length && slashParts[start] === '') {
    start += 1;
  }
  let rest = slashParts.slice(start).join('/');
  while (
    rest.toLowerCase().startsWith('refs/') ||
    rest.toLowerCase().startsWith('heads/')
  ) {
    rest = rest.toLowerCase().startsWith('refs/')
      ? rest.slice('refs/'.length)
      : rest.slice('heads/'.length);
  }
  return `heads/${rest}`;
}

void describe('ado-identifiers differential tests against independent reference oracle', () => {
  void it('matches reference oracle across arbitrary slash and backslash strings', async () => {
    const arb = fc.string({ maxLength: 60 });
    await fc.assert(
      fc.property(arb, (raw) => {
        assert.strictEqual(normalizeGitRepoPath(raw), oracleSlashPath(raw));
        assert.strictEqual(normalizeWikiPagePath(raw), oracleSlashPath(raw));
        assert.strictEqual(normalizeAdoFolderPath(raw), oracleFolderPath(raw));
        assert.strictEqual(normalizeGitBranchName(raw), oracleBranchName(raw));
        assert.strictEqual(normalizeGitFullRef(raw), oracleFullRef(raw));
        assert.strictEqual(
          normalizeGitBranchPrefix(raw),
          oracleBranchPrefix(raw),
        );
      }),
      { numRuns: 300 },
    );
  });
});
