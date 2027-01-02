import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { AzureDevOpsValidationError } from '../errors/azure-devops-errors.ts';
import {
  PROMPT_NAMES,
  renderPrompt,
  sanitizePromptValue,
} from './prompt-catalog.ts';

const tokenSecretArb = fc.stringMatching(/^[A-Za-z0-9._-]{20,40}$/);
const safeIdentifierArb = fc
  .stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,24}$/)
  .filter((s) => s.trim().length > 0);
const numericIdArb = fc.integer({ min: 1, max: 999_999 }).map(String);

function hasForbiddenControlByte(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) {
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

void describe('prompt-catalog property tests', () => {
  void it('never leaks Bearer/Basic tokens, URL credentials, or forbidden control bytes in rendered prompts', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...PROMPT_NAMES),
        safeIdentifierArb,
        safeIdentifierArb,
        numericIdArb,
        tokenSecretArb,
        fc.string({ minLength: 0, maxLength: 40 }),
        (promptName, project, repo, numId, secret, noise) => {
          const tainted = `${noise}\u0000\u001b Bearer \u0000${secret} ht\u0000tps://user:${secret}@dev.azure.com/org`;
          const argsByPrompt: Record<string, Record<string, string>> = {
            'pr-review': {
              projectId: `${project} ${tainted}`,
              repositoryId: repo,
              pullRequestId: numId,
            },
            'triage-ci-failure': {
              projectId: project,
              pipelineId: numId,
              runId: numId,
            },
            'sprint-standup': {
              projectId: project,
              teamId: `Team ${tainted}`,
            },
            'draft-bug-report': {
              projectId: project,
              title: `Bug ${tainted}`,
              symptom: `Failure ${tainted}`,
            },
            'release-readiness': {
              projectId: project,
              repositoryId: repo,
              branch: `release/${project}`,
            },
          };

          const first = renderPrompt(promptName, argsByPrompt[promptName]);
          const second = renderPrompt(promptName, argsByPrompt[promptName]);

          // Deterministic output
          assert.deepStrictEqual(first, second);
          assert.ok(first.messages.length >= 1);

          for (const msg of first.messages) {
            assert.strictEqual(msg.content.type, 'text');
            assert.strictEqual(msg.content.text.includes(secret), false);
            assert.strictEqual(
              hasForbiddenControlByte(msg.content.text),
              false,
            );
          }
          assert.strictEqual(first.description.includes(secret), false);
          assert.strictEqual(hasForbiddenControlByte(first.description), false);
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('sanitizePromptValue is idempotent and strips all forbidden control bytes', async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 100 }), (raw) => {
        const once = sanitizePromptValue(raw);
        const twice = sanitizePromptValue(once);
        assert.strictEqual(twice, once);
        assert.strictEqual(hasForbiddenControlByte(once), false);
      }),
      { numRuns: 200 },
    );
  });

  void it('missing or whitespace-only required arguments always fail with AzureDevOpsValidationError', async () => {
    const blankArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r', '\u0000'), {
        minLength: 0,
        maxLength: 8,
      })
      .map((chars) => chars.join(''));

    await fc.assert(
      fc.property(blankArb, (blank) => {
        assert.throws(
          () =>
            renderPrompt('pr-review', {
              repositoryId: blank,
              pullRequestId: '1',
            }),
          AzureDevOpsValidationError,
        );
        assert.throws(
          () =>
            renderPrompt('triage-ci-failure', {
              runId: blank,
            }),
          AzureDevOpsValidationError,
        );
        assert.throws(
          () =>
            renderPrompt('draft-bug-report', {
              title: blank,
            }),
          AzureDevOpsValidationError,
        );
      }),
      { numRuns: 100 },
    );
  });
});
