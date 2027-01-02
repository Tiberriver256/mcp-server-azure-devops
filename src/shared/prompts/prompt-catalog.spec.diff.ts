import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  GetPromptResultSchema,
  ListPromptsResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  PROMPT_NAMES,
  listPromptDefinitions,
  renderPrompt,
} from './prompt-catalog.ts';

const safeArgArb = fc
  .stringMatching(/^[A-Za-z0-9._ -]{1,20}$/)
  .filter((s) => s.trim().length > 0);
const numStrArb = fc.integer({ min: 1, max: 500_000 }).map(String);

void describe('prompt-catalog differential tests vs official MCP SDK Zod schemas', () => {
  void it('validates prompts/list payload strictly against ListPromptsResultSchema', () => {
    const payload = {
      prompts: listPromptDefinitions().map((p) => ({
        name: p.name,
        title: p.title,
        description: p.description,
        arguments: p.arguments.map((a) => ({ ...a })),
      })),
    };
    const parsed = ListPromptsResultSchema.parse(payload);
    assert.strictEqual(parsed.prompts.length, PROMPT_NAMES.length);
    for (const prompt of parsed.prompts) {
      assert.strictEqual(typeof prompt.title, 'string');
      assert.ok(prompt.description && prompt.description.length > 0);
      assert.ok(Array.isArray(prompt.arguments));
    }
  });

  void it('validates every rendered prompts/get payload across fuzz inputs against GetPromptResultSchema', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...PROMPT_NAMES),
        fc.option(safeArgArb, { nil: undefined }),
        safeArgArb,
        numStrArb,
        fc.option(safeArgArb, { nil: undefined }),
        (promptName, optProject, reqText, numId, optExtra) => {
          let args: Record<string, string>;
          switch (promptName) {
            case 'pr-review':
              args = {
                ...(optProject ? { projectId: optProject } : {}),
                repositoryId: reqText,
                pullRequestId: numId,
              };
              break;
            case 'triage-ci-failure':
              args = {
                ...(optProject ? { projectId: optProject } : {}),
                ...(optExtra ? { pipelineId: numId } : {}),
                runId: numId,
              };
              break;
            case 'sprint-standup':
              args = {
                ...(optProject ? { projectId: optProject } : {}),
                ...(optExtra ? { teamId: optExtra } : {}),
              };
              break;
            case 'draft-bug-report':
              args = {
                ...(optProject ? { projectId: optProject } : {}),
                title: reqText,
                ...(optExtra ? { symptom: optExtra } : {}),
              };
              break;
            case 'release-readiness':
              args = {
                ...(optProject ? { projectId: optProject } : {}),
                ...(optExtra ? { repositoryId: optExtra } : {}),
                ...(optExtra ? { branch: `release/${optExtra}` } : {}),
              };
              break;
          }

          const result = renderPrompt(promptName, args);
          const validated = GetPromptResultSchema.parse({
            description: result.description,
            messages: result.messages.map((m) => ({
              role: m.role,
              content: { ...m.content },
            })),
          });
          assert.strictEqual(validated.messages.length, 1);
          const firstMessage = validated.messages[0];
          assert.ok(firstMessage !== undefined);
          assert.strictEqual(firstMessage.role, 'user');
          assert.strictEqual(firstMessage.content.type, 'text');
        },
      ),
      { numRuns: 150 },
    );
  });
});
