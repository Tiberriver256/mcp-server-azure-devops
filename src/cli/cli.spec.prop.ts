import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { parseEnv } from 'node:util';
import * as fc from 'fast-check';
import { AzureDevOpsValidationError } from '../shared/errors/index.ts';
import { mergeClientMcpConfig } from './client-config.ts';
import {
  formatDotEnvValue,
  renderSelfDocumentingEnvFile,
} from './env-template.ts';
import { parseAzureDevOpsGitRemote } from './probe.ts';
import {
  LineStreamReader,
  PromptCancelledError,
  PromptEofError,
  parseSelectRawChunk,
  passwordPrompt,
  selectPrompt,
} from './prompts.ts';
import type { TerminalIO, TerminalInputLike } from './prompts.ts';

function createRawTtyMock(): {
  readonly input: PassThrough & TerminalInputLike;
  readonly io: TerminalIO;
  readonly reader: LineStreamReader;
  readonly getOutput: () => string;
} {
  const input: PassThrough & TerminalInputLike = Object.assign(
    new PassThrough(),
    {
      isTTY: true,
      isRaw: false,
      setRawMode(mode: boolean) {
        input.isRaw = mode;
        return input;
      },
    },
  );
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on('data', (c: Buffer | string) => {
    chunks.push(typeof c === 'string' ? c : c.toString('utf8'));
  });
  return {
    input,
    io: {
      input,
      output,
      isTTY: true,
      noColor: true,
      term: 'xterm-256color',
    },
    reader: new LineStreamReader(input),
    getOutput: () => chunks.join(''),
  };
}

void describe('CLI property-based and UI fuzz tests', () => {
  void it('UI fuzzer: selectPrompt never hangs, always returns a valid choice or cancel/eof, and always restores raw mode', async () => {
    const tokenArb = fc.oneof(
      fc.constant('\u001b[A'),
      fc.constant('\u001b[B'),
      fc.constant('\u001bOA'),
      fc.constant('\u001bOB'),
      fc.constant('\u001b[C'),
      fc.constant('\u001b[1;5D'),
      fc.constant('\u001b'),
      fc.constant('['),
      fc.constant('j'),
      fc.constant('k'),
      fc.constant('1'),
      fc.constant('2'),
      fc.constant('3'),
      fc.constant('9'),
      fc.constant('\u0000'),
      fc.constant('\u007f'),
      fc.constant('x'),
      fc.constant('日'),
    );

    const choices = [
      { value: 'v1', label: 'One' },
      { value: 'v2', label: 'Two' },
      { value: 'v3', label: 'Three' },
    ] as const;
    const validValues = new Set<string>(choices.map((c) => c.value));

    await fc.assert(
      fc.property(
        fc.array(tokenArb, { minLength: 0, maxLength: 20 }),
        fc.constantFrom('\r', '\n', '\u0003', '\u0004', 'eof'),
        async (tokens, terminator) => {
          const mock = createRawTtyMock();
          const promptPromise = selectPrompt(mock.io, mock.reader, {
            message: 'Fuzz menu',
            choices,
          });

          // Deliver chunks individually (including split escapes)
          for (const tok of tokens) {
            mock.input.write(tok);
          }
          if (terminator === 'eof') {
            mock.input.end();
          } else {
            mock.input.write(terminator);
          }

          try {
            const selected = await promptPromise;
            assert.ok(validValues.has(selected));
          } catch (err) {
            assert.ok(
              err instanceof PromptCancelledError ||
                err instanceof PromptEofError,
              `Unexpected error from selectPrompt fuzzer: ${String(err)}`,
            );
          } finally {
            assert.equal(
              mock.input.isRaw,
              false,
              'selectPrompt must always restore raw mode',
            );
            mock.reader.detach();
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('UI fuzzer: parseSelectRawChunk produces identical events regardless of chunk split boundaries', async () => {
    const seqArb = fc.array(
      fc.constantFrom(
        '\u001b[A',
        '\u001b[B',
        '\u001bOA',
        '\u001bOB',
        '\u001b[1;2C',
        'j',
        'k',
        '1',
        '2',
        'z',
        '\r',
      ),
      { minLength: 1, maxLength: 25 },
    );

    await fc.assert(
      fc.property(seqArb, (seq) => {
        const joined = seq.join('');
        const singlePass = parseSelectRawChunk(joined, 5, { escBuffer: '' });

        const carry = { escBuffer: '' };
        const charByChar: ReturnType<typeof parseSelectRawChunk> = [];
        for (const ch of joined) {
          charByChar.push(...parseSelectRawChunk(ch, 5, carry));
        }

        assert.deepEqual(charByChar, singlePass);
      }),
      { numRuns: 150 },
    );
  });

  void it('UI fuzzer: passwordPrompt NEVER echoes plaintext secrets across arbitrary chunks, backspaces, and ANSI noise', async () => {
    const safeCharArb = fc
      .integer({ min: 0x21, max: 0x7e })
      .map((c) => String.fromCharCode(c));
    const secretArb = fc
      .array(safeCharArb, { minLength: 4, maxLength: 32 })
      .map((arr) => arr.join(''));

    await fc.assert(
      fc.property(
        secretArb,
        fc.array(fc.constantFrom('\u001b[A', '\u001b[D', '\u0007', 'X\u007f'), {
          minLength: 0,
          maxLength: 6,
        }),
        async (secret, noise) => {
          const mock = createRawTtyMock();
          const promise = passwordPrompt(mock.io, mock.reader, {
            message: 'PAT',
            validate: (v) => (v.length > 0 ? undefined : 'empty'),
          });

          const mid = Math.floor(secret.length / 2);
          mock.input.write(secret.slice(0, mid));
          for (const n of noise) {
            mock.input.write(n);
          }
          mock.input.write(secret.slice(mid));
          mock.input.write('\r');

          const result = await promise;
          assert.equal(result, secret);
          assert.equal(mock.input.isRaw, false);
          assert.equal(
            mock.getOutput().includes(secret),
            false,
            'Plaintext secret must never appear in terminal output',
          );
          mock.reader.detach();
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('dotenv fuzzer: formatDotEnvValue round-trips verbatim through Node 24 util.parseEnv or fails closed without line injection', async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 64 }), (raw) => {
        if (/[\r\n\0]/.test(raw)) {
          assert.throws(
            () => formatDotEnvValue(raw, 'AZURE_DEVOPS_PAT'),
            AzureDevOpsValidationError,
          );
          return;
        }

        let formatted: string;
        try {
          formatted = formatDotEnvValue(raw, 'AZURE_DEVOPS_PAT');
        } catch (err) {
          assert.ok(err instanceof AzureDevOpsValidationError);
          return;
        }

        const rendered = renderSelfDocumentingEnvFile({
          orgUrl: 'https://dev.azure.com/contoso',
          authMethod: 'pat',
          pat: raw,
        });
        const parsed = parseEnv(rendered);
        assert.equal(parsed['AZURE_DEVOPS_PAT'], raw);
        // Never allow injected extra keys beyond the 3 active keys
        assert.deepEqual(Object.keys(parsed).sort(), [
          'AZURE_DEVOPS_AUTH_METHOD',
          'AZURE_DEVOPS_ORG_URL',
          'AZURE_DEVOPS_PAT',
        ]);
        assert.ok(formatted.length >= raw.length);
      }),
      { numRuns: 200 },
    );
  });

  void it('client config fuzzer: mergeClientMcpConfig preserves all sibling servers & top-level keys and is idempotent', async () => {
    const safeKeyArb = fc
      .stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{0,12}$/)
      .filter(
        (k) =>
          k !== 'azureDevOps' &&
          k !== 'mcpServers' &&
          k !== 'servers' &&
          k !== '__proto__',
      );

    await fc.assert(
      fc.property(
        fc.constantFrom<'claude-desktop' | 'cursor' | 'vscode'>(
          'claude-desktop',
          'cursor',
          'vscode',
        ),
        fc.dictionary(safeKeyArb, fc.string({ maxLength: 20 }), { maxKeys: 4 }),
        fc.dictionary(
          safeKeyArb,
          fc.record({
            command: fc.constant('npx'),
            args: fc.constant(['-y', 'other']),
          }),
          { maxKeys: 4 },
        ),
        (client, topLevelExtras, siblingServers) => {
          const rootKey = client === 'vscode' ? 'servers' : 'mcpServers';
          const initial = JSON.stringify({
            ...topLevelExtras,
            [rootKey]: siblingServers,
          });
          const opts = {
            envFilePath: '/home/user/.config/ado-mcp/ado-mcp.env',
          };
          const once = mergeClientMcpConfig(initial, client, opts);
          const twice = mergeClientMcpConfig(once, client, opts);

          // Idempotence
          assert.equal(twice, once);

          const parsed = JSON.parse(once) as Record<string, unknown>;
          for (const [k, v] of Object.entries(topLevelExtras)) {
            assert.equal(parsed[k], v);
          }
          const section = parsed[rootKey] as Record<string, unknown>;
          for (const [k, v] of Object.entries(siblingServers)) {
            assert.deepEqual(section[k], { ...v });
          }
          assert.ok(section['azureDevOps']);
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('git remote fuzzer: parseAzureDevOpsGitRemote never leaks embedded credentials into orgUrl', async () => {
    const tokenArb = fc.stringMatching(/^[a-zA-Z0-9]{4,16}$/);
    await fc.assert(
      fc.property(
        tokenArb,
        tokenArb,
        tokenArb,
        tokenArb,
        (user, pass, org, proj) => {
          // Prefix with underscores so secretPass cannot collide as a random
          // substring of the alphanumeric org or static hostname segments.
          const secretPass = `pat_${pass}_secret`;
          const cloudUrl = `https://${user}:${secretPass}@dev.azure.com/${org}/${proj}/_git/repo`;
          const parsedCloud = parseAzureDevOpsGitRemote(cloudUrl);
          assert.ok(parsedCloud);
          assert.equal(parsedCloud.orgUrl, `https://dev.azure.com/${org}`);
          assert.equal(new URL(parsedCloud.orgUrl).username, '');
          assert.equal(new URL(parsedCloud.orgUrl).password, '');
          assert.equal(parsedCloud.orgUrl.includes(secretPass), false);

          const serverUrl = `https://${user}:${secretPass}@ado.corp:8080/tfs/${org}/${proj}/_git/repo`;
          const parsedServer = parseAzureDevOpsGitRemote(serverUrl);
          assert.ok(parsedServer);
          assert.equal(parsedServer.orgUrl, `https://ado.corp:8080/tfs/${org}`);
          assert.equal(new URL(parsedServer.orgUrl).username, '');
          assert.equal(new URL(parsedServer.orgUrl).password, '');
          assert.equal(parsedServer.orgUrl.includes(secretPass), false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
