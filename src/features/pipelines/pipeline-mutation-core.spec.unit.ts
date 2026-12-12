import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  buildCreatePipelinePayload,
  buildCreatePipelineUrl,
  buildRenamedDefinitionPayload,
  isUuidString,
  normalizeCreatePipelineResult,
  normalizePipelineFolder,
  normalizeRenamePipelineResult,
  normalizeYamlPath,
  validatePipelineName,
} from './pipeline-mutation-core.ts';

const VALID_UUID = '11111111-2222-3333-4444-555555555555';

void describe('pipeline-mutation-core unit tests', () => {
  void describe('isUuidString', () => {
    void it('recognizes canonical UUIDs and rejects non-UUIDs', () => {
      assert.strictEqual(isUuidString(VALID_UUID), true);
      assert.strictEqual(isUuidString(`  ${VALID_UUID.toUpperCase()}  `), true);
      assert.strictEqual(isUuidString('my-repo'), false);
      assert.strictEqual(isUuidString(''), false);
    });
  });

  void describe('validatePipelineName', () => {
    void it('trims valid names and rejects empty, control, and forbidden chars', () => {
      assert.strictEqual(validatePipelineName('  Build-CI  '), 'Build-CI');
      assert.throws(
        () => validatePipelineName('   '),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => validatePipelineName('bad\u0000name'),
        AzureDevOpsValidationError,
      );
      for (const ch of ['/', '\\', ':', '*', '?', '"', '<', '>', '|']) {
        assert.throws(
          () => validatePipelineName(`bad${ch}name`, 'newName'),
          AzureDevOpsValidationError,
        );
      }
    });
  });

  void describe('normalizePipelineFolder', () => {
    void it('normalizes root, forward slashes, and repeated separators', () => {
      assert.strictEqual(normalizePipelineFolder(undefined), '\\');
      assert.strictEqual(normalizePipelineFolder('   '), '\\');
      assert.strictEqual(normalizePipelineFolder('///'), '\\');
      assert.strictEqual(normalizePipelineFolder('team/app/'), '\\team\\app');
      assert.strictEqual(
        normalizePipelineFolder('\\\\team\\\\sub\\\\'),
        '\\team\\sub',
      );
    });

    void it('rejects control chars, relative segments, and forbidden chars', () => {
      assert.throws(
        () => normalizePipelineFolder('team\napp'),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => normalizePipelineFolder('team/../secret'),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => normalizePipelineFolder('./team'),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => normalizePipelineFolder('team/bad:seg'),
        AzureDevOpsValidationError,
      );
    });
  });

  void describe('normalizeYamlPath', () => {
    void it('trims valid paths and rejects empty, control chars, and .. traversal', () => {
      assert.strictEqual(
        normalizeYamlPath('  /ci/azure-pipelines.yml  '),
        '/ci/azure-pipelines.yml',
      );
      assert.throws(() => normalizeYamlPath('   '), AzureDevOpsValidationError);
      assert.throws(
        () => normalizeYamlPath('/ci/\u0007pipe.yml'),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => normalizeYamlPath('/ci/../secret.yml'),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () => normalizeYamlPath('ci\\..\\secret.yml'),
        AzureDevOpsValidationError,
      );
    });
  });

  void describe('buildCreatePipelinePayload', () => {
    void it('builds azureReposGit payload with and without repositoryName', () => {
      const withName = buildCreatePipelinePayload({
        name: 'My CI',
        folder: 'apps/web',
        yamlPath: '/azure-pipelines.yml',
        repositoryId: VALID_UUID,
        repositoryName: 'web-repo',
      });
      assert.deepStrictEqual(withName, {
        name: 'My CI',
        folder: '\\apps\\web',
        configuration: {
          type: 'yaml',
          path: '/azure-pipelines.yml',
          repository: {
            id: VALID_UUID,
            name: 'web-repo',
            type: 'azureReposGit',
          },
        },
      });

      const withoutName = buildCreatePipelinePayload({
        name: 'My CI',
        yamlPath: '/azure-pipelines.yml',
        repositoryId: VALID_UUID,
      });
      assert.deepStrictEqual(withoutName.configuration.repository, {
        id: VALID_UUID,
        type: 'azureReposGit',
      });
    });

    void it('builds external provider payloads and validates serviceConnectionId UUID', () => {
      const gh = buildCreatePipelinePayload({
        name: 'GH CI',
        yamlPath: 'ci.yml',
        repositoryType: 'gitHub',
        repositoryId: 'owner/repo',
        serviceConnectionId: VALID_UUID,
      });
      assert.deepStrictEqual(gh.configuration.repository, {
        fullName: 'owner/repo',
        connection: { id: VALID_UUID },
        type: 'gitHub',
      });

      assert.throws(
        () =>
          buildCreatePipelinePayload({
            name: 'GH CI',
            yamlPath: 'ci.yml',
            repositoryType: 'bitbucket',
            repositoryId: 'owner/repo',
          }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () =>
          buildCreatePipelinePayload({
            name: 'GH CI',
            yamlPath: 'ci.yml',
            repositoryType: 'gitHubEnterprise',
            repositoryId: 'owner/repo',
            serviceConnectionId: 'not-a-uuid',
          }),
        AzureDevOpsValidationError,
      );
    });

    void it('rejects empty or control-char repositoryId', () => {
      assert.throws(
        () =>
          buildCreatePipelinePayload({
            name: 'CI',
            yamlPath: 'ci.yml',
            repositoryId: '   ',
          }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () =>
          buildCreatePipelinePayload({
            name: 'CI',
            yamlPath: 'ci.yml',
            repositoryId: 'repo\u001f',
          }),
        AzureDevOpsValidationError,
      );
    });
  });

  void describe('buildCreatePipelineUrl & normalizeCreatePipelineResult', () => {
    void it('builds encoded URL and normalizes full and minimal responses', () => {
      assert.strictEqual(
        buildCreatePipelineUrl({
          coreBaseUrl: 'https://dev.azure.com/myorg///',
          projectId: 'My Project',
          apiVersion: '7.1',
        }),
        'https://dev.azure.com/myorg/My%20Project/_apis/pipelines?api-version=7.1',
      );

      const full = normalizeCreatePipelineResult(
        {
          id: 77,
          name: 'Build-CI',
          folder: '/apps/api',
          revision: 1,
          url: 'https://dev.azure.com/org/proj/_apis/pipelines/77',
          _links: {
            web: {
              href: 'https://dev.azure.com/org/proj/_build?definitionId=77',
            },
          },
        },
        {
          projectId: 'Proj',
          fallbackName: 'Fallback',
          fallbackFolder: '\\',
          yamlPath: '/azure-pipelines.yml',
          repositoryType: 'azureReposGit',
          repositoryId: VALID_UUID,
          repositoryName: 'api-repo',
        },
      );
      assert.deepStrictEqual(full, {
        projectId: 'Proj',
        id: 77,
        name: 'Build-CI',
        folder: '\\apps\\api',
        revision: 1,
        url: 'https://dev.azure.com/org/proj/_apis/pipelines/77',
        webUrl: 'https://dev.azure.com/org/proj/_build?definitionId=77',
        yamlPath: '/azure-pipelines.yml',
        repositoryType: 'azureReposGit',
        repositoryId: VALID_UUID,
        repositoryName: 'api-repo',
      });

      const minimal = normalizeCreatePipelineResult(
        { id: 88 },
        {
          projectId: 'Proj',
          fallbackName: 'Fallback',
          fallbackFolder: '\\root',
          yamlPath: '/ci.yml',
          repositoryType: 'gitHub',
          repositoryId: 'org/repo',
        },
      );
      assert.deepStrictEqual(minimal, {
        projectId: 'Proj',
        id: 88,
        name: 'Fallback',
        folder: '\\root',
        yamlPath: '/ci.yml',
        repositoryType: 'gitHub',
        repositoryId: 'org/repo',
      });

      assert.throws(
        () =>
          normalizeCreatePipelineResult(null, {
            projectId: 'Proj',
            fallbackName: 'Fallback',
            fallbackFolder: '\\',
            yamlPath: '/ci.yml',
            repositoryType: 'azureReposGit',
            repositoryId: VALID_UUID,
          }),
        AzureDevOpsValidationError,
      );
    });
  });

  void describe('buildRenamedDefinitionPayload & normalizeRenamePipelineResult', () => {
    void it('preserves existing fields, updates name/path/comment, and normalizes result', () => {
      const planned = buildRenamedDefinitionPayload(
        { id: 12, name: 'OldName', path: '\\legacy', revision: 4 },
        {
          pipelineId: 12,
          newName: 'NewName',
          newFolder: 'modern/ci',
          comment: '  Renamed for clarity  ',
        },
      );

      assert.strictEqual(planned.previousName, 'OldName');
      assert.strictEqual(planned.previousFolder, '\\legacy');
      assert.strictEqual(planned.nextName, 'NewName');
      assert.strictEqual(planned.nextFolder, '\\modern\\ci');
      assert.strictEqual(planned.comment, 'Renamed for clarity');
      assert.strictEqual(planned.updated.name, 'NewName');
      assert.strictEqual(planned.updated.path, '\\modern\\ci');
      assert.strictEqual(planned.updated.comment, 'Renamed for clarity');

      const normalized = normalizeRenamePipelineResult(
        {
          id: 12,
          name: 'NewName',
          path: '\\modern\\ci',
          revision: 5,
          url: 'https://dev.azure.com/org/proj/_apis/build/Definitions/12',
          _links: {
            web: {
              href: 'https://dev.azure.com/org/proj/_build?definitionId=12',
            },
          },
        },
        {
          projectId: 'Proj',
          pipelineId: 12,
          previousName: planned.previousName,
          previousFolder: planned.previousFolder,
          fallbackName: planned.nextName,
          fallbackFolder: planned.nextFolder,
          comment: planned.comment,
        },
      );
      assert.deepStrictEqual(normalized, {
        projectId: 'Proj',
        pipelineId: 12,
        previousName: 'OldName',
        name: 'NewName',
        previousFolder: '\\legacy',
        folder: '\\modern\\ci',
        revision: 5,
        comment: 'Renamed for clarity',
        url: 'https://dev.azure.com/org/proj/_apis/build/Definitions/12',
        webUrl: 'https://dev.azure.com/org/proj/_build?definitionId=12',
      });
    });

    void it('preserves folder when newFolder omitted, handles blank comment/missing fields, and rejects invalid pipelineId', () => {
      const planned = buildRenamedDefinitionPayload(
        {},
        { pipelineId: 9, newName: 'Renamed', comment: '   ' },
      );
      assert.strictEqual(planned.previousName, '');
      assert.strictEqual(planned.previousFolder, '\\');
      assert.strictEqual(planned.nextFolder, '\\');
      assert.strictEqual(planned.comment, undefined);

      const minimal = normalizeRenamePipelineResult(
        { _links: { web: { href: '   ' } } },
        {
          projectId: 'Proj',
          pipelineId: 9,
          previousName: '',
          previousFolder: '\\',
          fallbackName: 'Renamed',
          fallbackFolder: '\\',
        },
      );
      assert.deepStrictEqual(minimal, {
        projectId: 'Proj',
        pipelineId: 9,
        previousName: '',
        name: 'Renamed',
        previousFolder: '\\',
        folder: '\\',
      });

      const noWebLink = normalizeRenamePipelineResult(
        { _links: {} },
        {
          projectId: 'Proj',
          pipelineId: 9,
          previousName: '',
          previousFolder: '\\',
          fallbackName: 'Renamed',
          fallbackFolder: '\\',
        },
      );
      assert.strictEqual(noWebLink.webUrl, undefined);

      const noLinks = normalizeRenamePipelineResult(
        {},
        {
          projectId: 'Proj',
          pipelineId: 9,
          previousName: '',
          previousFolder: '\\',
          fallbackName: 'Renamed',
          fallbackFolder: '\\',
        },
      );
      assert.strictEqual(noLinks.webUrl, undefined);

      assert.throws(
        () =>
          buildRenamedDefinitionPayload(
            {},
            { pipelineId: 0, newName: 'Renamed' },
          ),
        AzureDevOpsValidationError,
      );
    });
  });
});
