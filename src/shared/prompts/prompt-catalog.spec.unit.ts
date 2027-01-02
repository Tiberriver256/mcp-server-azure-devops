import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../errors/azure-devops-errors.ts';
import {
  PROMPT_NAMES,
  getPromptDefinition,
  listPromptDefinitions,
  renderPrompt,
  sanitizePromptValue,
} from './prompt-catalog.ts';

void describe('prompt-catalog unit tests', () => {
  void it('lists all five curated workflow prompts with typed arguments and returns defensive copies', () => {
    const prompts = listPromptDefinitions();
    assert.deepStrictEqual(
      prompts.map((p) => p.name),
      [...PROMPT_NAMES],
    );
    assert.strictEqual(prompts.length, 5);

    const prReview = getPromptDefinition('pr-review');
    assert.ok(prReview);
    assert.strictEqual(prReview.title, 'Pull Request Code Review');
    assert.deepStrictEqual(
      prReview.arguments.map((a) => [a.name, a.required]),
      [
        ['projectId', false],
        ['repositoryId', true],
        ['pullRequestId', true],
      ],
    );

    assert.strictEqual(getPromptDefinition('does-not-exist'), undefined);
  });

  void it('renders all five workflow prompts with explicit, default, and optional arguments', () => {
    const prRes = renderPrompt('pr-review', {
      projectId: 'Core',
      repositoryId: 'web-app',
      pullRequestId: '42',
    });
    assert.strictEqual(
      prRes.description,
      'Review pull request #42 in Core/web-app.',
    );
    assert.strictEqual(prRes.messages.length, 1);
    const prMsg = prRes.messages[0];
    assert.ok(prMsg !== undefined);
    assert.strictEqual(prMsg.role, 'user');
    assert.match(prMsg.content.text, /get_pull_request_changes/);
    assert.match(prMsg.content.text, /Core/);

    const prFallback = renderPrompt(
      'pr-review',
      { repositoryId: 'web-app', pullRequestId: '99' },
      { defaultProject: 'FallbackProj' },
    );
    assert.match(prFallback.description, /FallbackProj\/web-app/);

    const prNoDefault = renderPrompt('pr-review', {
      repositoryId: 'web-app',
      pullRequestId: '7',
    });
    assert.match(prNoDefault.description, /<default project>\/web-app/);

    const ciWithPipeline = renderPrompt('triage-ci-failure', {
      projectId: 'Core',
      pipelineId: '12',
      runId: '501',
    });
    const ciWithPipelineMsg = ciWithPipeline.messages[0];
    assert.ok(ciWithPipelineMsg !== undefined);
    assert.match(
      ciWithPipelineMsg.content.text,
      /get_pipeline_run \(projectId: "Core", pipelineId: 12, runId: 501\)/,
    );
    assert.match(ciWithPipelineMsg.content.text, /get_pipeline_log/);

    const ciWithoutPipeline = renderPrompt('triage-ci-failure', {
      runId: '502',
    });
    const ciWithoutPipelineMsg = ciWithoutPipeline.messages[0];
    assert.ok(ciWithoutPipelineMsg !== undefined);
    assert.match(
      ciWithoutPipelineMsg.content.text,
      /get_pipeline_timeline \(projectId: "<default project>", runId: 502\)/,
    );

    const standupDefault = renderPrompt('sprint-standup', undefined, {
      defaultProject: 'Boards',
    });
    assert.strictEqual(
      standupDefault.description,
      'Summarize current sprint standup for Boards (the default team).',
    );
    const standupDefaultMsg = standupDefault.messages[0];
    assert.ok(standupDefaultMsg !== undefined);
    assert.match(
      standupDefaultMsg.content.text,
      /list_team_iterations \(projectId: "Boards", timeframe: "current"\)/,
    );

    const standupTeam = renderPrompt('sprint-standup', {
      projectId: 'Boards',
      teamId: 'Platform Team',
    });
    const standupTeamMsg = standupTeam.messages[0];
    assert.ok(standupTeamMsg !== undefined);
    assert.match(standupTeamMsg.content.text, /teamId: "Platform Team"/);

    const bugBasic = renderPrompt('draft-bug-report', {
      title: 'OAuth refresh loop',
    });
    const bugBasicMsg = bugBasic.messages[0];
    assert.ok(bugBasicMsg !== undefined);
    assert.match(bugBasicMsg.content.text, /get_work_item_type/);
    assert.strictEqual(
      bugBasicMsg.content.text.includes('Observed symptom:'),
      false,
    );

    const bugWithSymptom = renderPrompt('draft-bug-report', {
      projectId: 'Core',
      title: 'OAuth refresh loop',
      symptom: 'HTTP 401 after 55 minutes',
    });
    const bugWithSymptomMsg = bugWithSymptom.messages[0];
    assert.ok(bugWithSymptomMsg !== undefined);
    assert.match(
      bugWithSymptomMsg.content.text,
      /Observed symptom: HTTP 401 after 55 minutes/,
    );

    const releaseMinimal = renderPrompt('release-readiness', {});
    assert.strictEqual(
      releaseMinimal.description,
      'Assess release readiness for <default project> (branch "main").',
    );
    const releaseMinimalMsg = releaseMinimal.messages[0];
    assert.ok(releaseMinimalMsg !== undefined);
    assert.match(
      releaseMinimalMsg.content.text,
      /list_repositories \(projectId: "<default project>"\)/,
    );

    const releaseWithHints = renderPrompt(
      'release-readiness',
      { branch: 'release/2.0' },
      { defaultProject: 'Core', defaultRepository: 'api' },
    );
    assert.strictEqual(
      releaseWithHints.description,
      'Assess release readiness for Core (repository "api", branch "release/2.0").',
    );
    const releaseWithHintsMsg = releaseWithHints.messages[0];
    assert.ok(releaseWithHintsMsg !== undefined);
    assert.match(releaseWithHintsMsg.content.text, /repositoryId: "api"/);

    const releaseWithBlankHints = renderPrompt(
      'release-readiness',
      { projectId: undefined },
      { defaultProject: '   ', defaultRepository: '  ' },
    );
    assert.strictEqual(
      releaseWithBlankHints.description,
      'Assess release readiness for <default project> (branch "main").',
    );
  });

  void it('redacts secrets and strips non-printable control characters while preserving tabs and newlines', () => {
    const sanitized = sanitizePromptValue(
      '  line1\tcol2\nline2\u0000\u0007\u007f\u0085 Authorization: Bearer superSecretToken1234567890 https://alice:pw@dev.azure.com/org  ',
    );
    assert.strictEqual(sanitized.includes('superSecretToken1234567890'), false);
    assert.strictEqual(sanitized.includes('alice:pw'), false);
    assert.strictEqual(sanitized.includes('\u0000'), false);
    assert.strictEqual(sanitized.includes('\u0007'), false);
    assert.strictEqual(sanitized.includes('\u007f'), false);
    assert.strictEqual(sanitized.includes('\u0085'), false);
    assert.ok(sanitized.includes('line1\tcol2\nline2'));
    assert.ok(sanitized.includes('[REDACTED]'));

    // Control-byte smuggling inside secret tokens or URL schemes must still be redacted
    const smuggledBearer = sanitizePromptValue(
      'Bearer \u0000supersecrettoken1234567890',
    );
    assert.strictEqual(
      smuggledBearer.includes('supersecrettoken1234567890'),
      false,
    );
    assert.ok(smuggledBearer.includes('[REDACTED]'));

    const smuggledUrl = sanitizePromptValue(
      'ht\u0000tps://user:secretpat@dev.azure.com/org',
    );
    assert.strictEqual(smuggledUrl.includes('secretpat'), false);
    assert.ok(smuggledUrl.includes('[REDACTED]'));
  });

  void it('throws AzureDevOpsValidationError for unknown prompts, invalid argument containers, non-string values, and missing required args', () => {
    assert.throws(
      () => renderPrompt('unknown-Bearer superSecretToken1234567890'),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsValidationError);
        assert.strictEqual(
          err.message.includes('superSecretToken1234567890'),
          false,
        );
        assert.match(err.message, /Unknown prompt/);
        return true;
      },
    );

    assert.throws(
      () => renderPrompt('sprint-standup', ['not-an-object']),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () => renderPrompt('sprint-standup', null),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () =>
        renderPrompt('pr-review', {
          repositoryId: 'repo',
          pullRequestId: 42,
        }),
      /must be a string/,
    );
    assert.throws(
      () =>
        renderPrompt('pr-review', {
          repositoryId: '   ',
          pullRequestId: '42',
        }),
      /Missing required argument 'repositoryId'/,
    );
    assert.throws(
      () => renderPrompt('triage-ci-failure', {}),
      /Missing required argument 'runId'/,
    );
    assert.throws(
      () => renderPrompt('draft-bug-report', { symptom: 'crashes' }),
      /Missing required argument 'title'/,
    );
  });
});
