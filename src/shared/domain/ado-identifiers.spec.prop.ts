import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  normalizeAdoFolderPath,
  normalizeGitBranchName,
  normalizeGitBranchPrefix,
  normalizeGitFullRef,
  normalizeGitRepoPath,
  normalizeOptionalGitFullRef,
  normalizeWikiPagePath,
  parseGitRepoPath,
} from './ado-identifiers.ts';

const dirtyPathArb = fc.string({ maxLength: 60 });
const branchSegmentArb = fc
  .stringMatching(/^[a-zA-Z0-9._-]{1,12}$/)
  .filter((s) => s.toLowerCase() !== 'refs' && s.toLowerCase() !== 'heads');
const bareBranchArb = fc
  .array(branchSegmentArb, { minLength: 1, maxLength: 4 })
  .map((parts) => parts.join('/'));

void describe('ado-identifiers property tests', () => {
  void it('normalizeGitRepoPath and normalizeWikiPagePath are idempotent and always produce canonical slash form', async () => {
    await fc.assert(
      fc.property(fc.option(dirtyPathArb, { nil: undefined }), (raw) => {
        const repoPath = normalizeGitRepoPath(raw);
        assert.strictEqual(repoPath.startsWith('/'), true);
        assert.strictEqual(repoPath.includes('\\'), false);
        assert.strictEqual(repoPath.includes('//'), false);
        if (repoPath !== '/') {
          assert.strictEqual(repoPath.endsWith('/'), false);
        }
        assert.strictEqual(normalizeGitRepoPath(repoPath), repoPath);
        assert.strictEqual(normalizeWikiPagePath(raw), repoPath);
      }),
      { numRuns: 200 },
    );
  });

  void it('parseGitRepoPath matches normalizeGitRepoPath and reports trailing slash accurately', async () => {
    await fc.assert(
      fc.property(fc.option(dirtyPathArb, { nil: undefined }), (raw) => {
        const parsed = parseGitRepoPath(raw);
        assert.strictEqual(parsed.path, normalizeGitRepoPath(raw));
        if (parsed.path === '/') {
          assert.strictEqual(parsed.hasTrailingSlash, false);
        }
        const reparsed = parseGitRepoPath(parsed.path);
        assert.deepStrictEqual(reparsed, {
          path: parsed.path,
          hasTrailingSlash: false,
        });
      }),
      { numRuns: 200 },
    );
  });

  void it('normalizeGitBranchName strips refs/heads/ and heads/ prefixes and is idempotent on bare branch names', async () => {
    await fc.assert(
      fc.property(
        bareBranchArb,
        fc.constantFrom(
          '',
          'refs/heads/',
          'REFS/HEADS/',
          'heads/',
          'HEADS/',
          '  refs/heads/',
        ),
        (bare, prefix) => {
          const normalized = normalizeGitBranchName(`${prefix}${bare}  `);
          assert.strictEqual(normalized, bare);
          assert.strictEqual(normalizeGitBranchName(normalized), normalized);
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('normalizeGitFullRef and normalizeOptionalGitFullRef are idempotent and produce refs/* for all non-whitespace inputs', async () => {
    await fc.assert(
      fc.property(dirtyPathArb, (raw) => {
        const once = normalizeGitFullRef(raw);
        const opt = normalizeOptionalGitFullRef(raw);
        if (raw.trim().length === 0) {
          assert.strictEqual(once, '');
          assert.strictEqual(opt, undefined);
        } else {
          assert.strictEqual(once.startsWith('refs/'), true);
          assert.strictEqual(once.includes('\\'), false);
          assert.strictEqual(once.includes('//'), false);
          assert.strictEqual(normalizeGitFullRef(once), once);
          assert.strictEqual(opt, once);
        }
      }),
      { numRuns: 200 },
    );
  });

  void it('normalizeGitBranchPrefix is idempotent and never produces heads/heads/ or heads/refs/', async () => {
    await fc.assert(
      fc.property(fc.option(dirtyPathArb, { nil: undefined }), (raw) => {
        const once = normalizeGitBranchPrefix(raw);
        assert.strictEqual(once.startsWith('heads/'), true);
        assert.strictEqual(once.startsWith('heads/heads/'), false);
        assert.strictEqual(once.startsWith('heads/refs/'), false);
        assert.strictEqual(once.includes('\\'), false);
        assert.strictEqual(once.includes('//'), false);
        assert.strictEqual(normalizeGitBranchPrefix(once), once);
      }),
      { numRuns: 200 },
    );
  });

  void it('normalizeAdoFolderPath is idempotent and always produces canonical backslash-rooted form', async () => {
    await fc.assert(
      fc.property(fc.option(dirtyPathArb, { nil: undefined }), (raw) => {
        const once = normalizeAdoFolderPath(raw);
        assert.strictEqual(once.startsWith('\\'), true);
        assert.strictEqual(once.includes('/'), false);
        assert.strictEqual(once.includes('\\\\'), false);
        if (once !== '\\') {
          assert.strictEqual(once.endsWith('\\'), false);
        }
        assert.strictEqual(normalizeAdoFolderPath(once), once);
      }),
      { numRuns: 200 },
    );
  });
});
