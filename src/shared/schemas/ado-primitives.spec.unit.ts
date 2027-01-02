import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { toJsonSchema } from '../utils/to-json-schema.ts';
import {
  gitBranchNameSchema,
  gitFullRefSchema,
  gitRepoPathSchema,
  optionalGitBranchNameSchema,
  optionalGitFullRefSchema,
  optionalGitRepoPathSchema,
  optionalWikiPagePathSchema,
  wikiPagePathSchema,
} from './ado-primitives.ts';

void describe('ado-primitives Zod boundary schemas', () => {
  void it('normalizes Git repo paths and supports optional trailing-slash preservation', () => {
    const req = gitRepoPathSchema();
    assert.strictEqual(req.parse('//src//file.ts'), '/src/file.ts');
    assert.strictEqual(req.parse('src\\file.ts'), '/src/file.ts');
    assert.strictEqual(req.parse(' /src/ '), '/src');
    assert.strictEqual(req.safeParse('').success, false);
    assert.strictEqual(req.safeParse('   ').success, false);

    const opt = optionalGitRepoPathSchema();
    assert.strictEqual(opt.parse(undefined), undefined);
    assert.strictEqual(opt.parse('src\\app.ts'), '/src/app.ts');

    const withDir = optionalGitRepoPathSchema({ preserveTrailingSlash: true });
    assert.strictEqual(withDir.parse(undefined), undefined);
    assert.strictEqual(withDir.parse('//src//file.ts'), '/src/file.ts');
    assert.strictEqual(withDir.parse('/src/'), '/src/');
    assert.strictEqual(withDir.parse('src\\'), '/src/');
    assert.strictEqual(withDir.parse('/'), '/');
  });

  void it('normalizes bare Git branch names and rejects empty or prefix-only values', () => {
    const req = gitBranchNameSchema();
    assert.strictEqual(req.parse('main'), 'main');
    assert.strictEqual(req.parse('  refs/heads/main  '), 'main');
    assert.strictEqual(req.parse('heads/feature/x'), 'feature/x');
    for (const bad of ['', '   ', 'refs/heads/', '  refs/heads/  ', 'heads/']) {
      assert.strictEqual(
        req.safeParse(bad).success,
        false,
        `expected '${bad}' to fail`,
      );
    }

    const opt = optionalGitBranchNameSchema();
    assert.strictEqual(opt.parse(undefined), undefined);
    assert.strictEqual(opt.parse('refs/heads/main'), 'main');
  });

  void it('normalizes full Git refs and rejects empty or prefix-only values', () => {
    const req = gitFullRefSchema();
    assert.strictEqual(req.parse('main'), 'refs/heads/main');
    assert.strictEqual(req.parse('  refs/heads/main  '), 'refs/heads/main');
    assert.strictEqual(req.parse('heads/feature/x'), 'refs/heads/feature/x');
    assert.strictEqual(req.parse('refs/tags/v1.0'), 'refs/tags/v1.0');
    assert.strictEqual(req.parse('refs/pull/42/merge'), 'refs/pull/42/merge');
    for (const bad of ['', '   ', '/', 'refs/', 'refs/heads/', 'heads/']) {
      assert.strictEqual(
        req.safeParse(bad).success,
        false,
        `expected '${bad}' to fail`,
      );
    }

    const opt = optionalGitFullRefSchema();
    assert.strictEqual(opt.parse(undefined), undefined);
    assert.strictEqual(opt.parse('main'), 'refs/heads/main');
  });

  void it('normalizes Wiki page paths', () => {
    const req = wikiPagePathSchema();
    assert.strictEqual(req.parse(' /Page/ '), '/Page');
    assert.strictEqual(req.parse('Parent\\Child\\'), '/Parent/Child');
    assert.strictEqual(req.safeParse('').success, false);
    assert.strictEqual(req.safeParse('   ').success, false);

    const opt = optionalWikiPagePathSchema();
    assert.strictEqual(opt.parse(undefined), undefined);
    assert.strictEqual(opt.parse(' /Page/ '), '/Page');
  });

  void it('emits clean Draft-07 string JSON Schema via toJsonSchema and preserves descriptions', () => {
    const schema = z.object({
      path: gitRepoPathSchema().describe('Repository path'),
      branchName: gitBranchNameSchema().describe('Branch without refs/heads/'),
      sourceRefName: gitFullRefSchema().describe('Source ref (refs/heads/...)'),
      pagePath: optionalWikiPagePathSchema().describe('Optional wiki page'),
    });

    const jsonSchema = toJsonSchema(schema) as {
      type: string;
      properties: Record<string, { type: string; description?: string }>;
      required: string[];
    };

    assert.strictEqual(jsonSchema.type, 'object');
    assert.deepStrictEqual(jsonSchema.required, [
      'path',
      'branchName',
      'sourceRefName',
    ]);
    assert.strictEqual(jsonSchema.properties['path']?.type, 'string');
    assert.strictEqual(
      jsonSchema.properties['path']?.description,
      'Repository path',
    );
    assert.strictEqual(jsonSchema.properties['branchName']?.type, 'string');
    assert.strictEqual(
      jsonSchema.properties['branchName']?.description,
      'Branch without refs/heads/',
    );
    assert.strictEqual(jsonSchema.properties['sourceRefName']?.type, 'string');
    assert.strictEqual(
      jsonSchema.properties['sourceRefName']?.description,
      'Source ref (refs/heads/...)',
    );
    assert.strictEqual(jsonSchema.properties['pagePath']?.type, 'string');
    assert.strictEqual(
      jsonSchema.properties['pagePath']?.description,
      'Optional wiki page',
    );
  });
});
