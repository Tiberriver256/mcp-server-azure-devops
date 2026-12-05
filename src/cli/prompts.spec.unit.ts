import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import {
  LineStreamReader,
  PromptCancelledError,
  PromptEofError,
  confirmPrompt,
  countRenderedRows,
  parseSelectRawChunk,
  passwordPrompt,
  selectPrompt,
  textPrompt,
} from './prompts.ts';
import type { TerminalIO, TerminalInputLike } from './prompts.ts';

interface MockTtyHarness {
  readonly input: PassThrough & TerminalInputLike;
  readonly io: TerminalIO;
  readonly reader: LineStreamReader;
  readonly getOutput: () => string;
  readonly rawModeHistory: boolean[];
}

function createHarness(
  options: {
    readonly isTTY?: boolean;
    readonly term?: string;
    readonly noColor?: boolean;
  } = {},
): MockTtyHarness {
  const input = new PassThrough() as PassThrough & TerminalInputLike;
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on('data', (chunk: Buffer | string) => {
    chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  });

  const rawModeHistory: boolean[] = [];
  const isTTY = options.isTTY ?? false;
  input.isTTY = isTTY;
  input.isRaw = false;
  if (isTTY) {
    input.setRawMode = (mode: boolean) => {
      input.isRaw = mode;
      rawModeHistory.push(mode);
      return input;
    };
  }

  const io: TerminalIO = {
    input,
    output,
    isTTY,
    noColor: options.noColor ?? true,
    term: options.term ?? (isTTY ? 'xterm-256color' : 'dumb'),
  };
  const reader = new LineStreamReader(input);
  return {
    input,
    io,
    reader,
    getOutput: () => chunks.join(''),
    rawModeHistory,
  };
}

void describe('prompts', () => {
  void it('reads CRLF and multi-line piped input sequentially without losing buffered lines', async () => {
    const h = createHarness({ isTTY: false });
    h.input.end('first\r\nsecond\nthird');

    const a = await textPrompt(h.io, h.reader, { message: 'A' });
    const b = await textPrompt(h.io, h.reader, { message: 'B' });
    const c = await textPrompt(h.io, h.reader, { message: 'C' });
    assert.deepEqual([a, b, c], ['first', 'second', 'third']);
    h.reader.detach();
  });

  void it('re-prompts on validation failure and accepts default on empty Enter', async () => {
    const h = createHarness({ isTTY: false });
    h.input.end('bad\n\n');

    const val = await textPrompt(h.io, h.reader, {
      message: 'URL',
      defaultValue: 'https://dev.azure.com/contoso',
      validate: (v) => (v.startsWith('https://') ? undefined : 'Must be https'),
    });
    assert.equal(val, 'https://dev.azure.com/contoso');
    assert.match(h.getOutput(), /Must be https/);
    h.reader.detach();
  });

  void it('confirmPrompt handles yes, no, default, and invalid retry', async () => {
    const h = createHarness({ isTTY: false });
    h.input.end('maybe\nyes\nno\n\n');

    assert.equal(
      await confirmPrompt(h.io, h.reader, {
        message: 'Q1',
        defaultValue: false,
      }),
      true,
    );
    assert.equal(
      await confirmPrompt(h.io, h.reader, {
        message: 'Q2',
        defaultValue: true,
      }),
      false,
    );
    assert.equal(
      await confirmPrompt(h.io, h.reader, {
        message: 'Q3',
        defaultValue: true,
      }),
      true,
    );
    assert.match(h.getOutput(), /Enter y or n/);
    h.reader.detach();
  });

  void it('passwordPrompt masks input in raw TTY, supports backspace & paste, and never echoes plaintext', async () => {
    const h = createHarness({ isTTY: true });
    const secret = 's3cr3t-PAT!token';
    const promise = passwordPrompt(h.io, h.reader, {
      message: 'PAT',
      validate: (v) => (v.length > 0 ? undefined : 'Empty'),
    });

    // Type part of secret, type an extra typo 'X', backspace it, send an arrow escape (ignored), paste rest, press Enter
    h.input.write('s3cr3t-');
    h.input.write('X\u007f');
    h.input.write('\u001b[D');
    h.input.write('PAT!token\r');

    const entered = await promise;
    assert.equal(entered, secret);
    assert.equal(h.input.isRaw, false, 'must restore raw mode');
    assert.equal(h.getOutput().includes(secret), false);
    assert.equal(h.getOutput().includes('s3cr3t'), false);
    assert.ok(h.getOutput().includes('***'));
    h.reader.detach();
  });

  void it('passwordPrompt cancels cleanly on Ctrl+C and throws PromptEofError on Ctrl+D', async () => {
    const h1 = createHarness({ isTTY: true });
    const p1 = passwordPrompt(h1.io, h1.reader, { message: 'PAT' });
    h1.input.write('abc\u0003');
    await assert.rejects(p1, PromptCancelledError);
    assert.equal(h1.input.isRaw, false);

    const h2 = createHarness({ isTTY: true });
    const p2 = passwordPrompt(h2.io, h2.reader, { message: 'PAT' });
    h2.input.write('\u0004');
    await assert.rejects(p2, PromptEofError);
    assert.equal(h2.input.isRaw, false);
  });

  void it('selectPrompt supports raw TTY arrow keys, split escape buffers, j/k, and 1..9 jump', async () => {
    const h = createHarness({ isTTY: true });
    const promise = selectPrompt(h.io, h.reader, {
      message: 'Pick one',
      choices: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
        { value: 'c', label: 'Gamma' },
      ],
    });

    // Split ESC [ B across 3 chunks (moves 0 -> 1), then 'j' (1 -> 2), then ESC O A (2 -> 1), then Enter
    h.input.write('\u001b');
    h.input.write('[');
    h.input.write('B');
    h.input.write('j');
    h.input.write('\u001bOA');
    h.input.write('\r');

    const chosen = await promise;
    assert.equal(chosen, 'b');
    assert.equal(h.input.isRaw, false);
    h.reader.detach();
  });

  void it('selectPrompt falls back to numbered input on TERM=dumb and non-TTY', async () => {
    const h = createHarness({ isTTY: true, term: 'dumb' });
    h.input.end('99\n2\n');

    const chosen = await selectPrompt(h.io, h.reader, {
      message: 'Pick one',
      choices: [
        { value: 'first', label: 'First' },
        { value: 'second', label: 'Second' },
      ],
    });
    assert.equal(chosen, 'second');
    assert.deepEqual(h.rawModeHistory, [], 'TERM=dumb must not enter raw mode');
    assert.match(h.getOutput(), /Enter a number from 1 to 2/);
    h.reader.detach();
  });

  void it('passwordPrompt still uses raw masking on TERM=dumb TTY and supports Ctrl+U line clear', async () => {
    const h = createHarness({ isTTY: true, term: 'dumb' });
    const secret = 'finalSecret99';
    const promise = passwordPrompt(h.io, h.reader, { message: 'PAT' });

    // Type wrong prefix, clear it with Ctrl+U (\u0015), then type actual secret
    h.input.write('wrongPrefix\u0015');
    h.input.write(`${secret}\r`);

    const entered = await promise;
    assert.equal(entered, secret);
    assert.equal(h.input.isRaw, false);
    assert.equal(h.rawModeHistory.includes(true), true);
    assert.equal(h.getOutput().includes('wrongPrefix'), false);
    assert.equal(h.getOutput().includes(secret), false);
    h.reader.detach();
  });

  void it('countRenderedRows accounts for line wrapping and strips ANSI escapes for narrow terminals', () => {
    const styled86 = `\u001b[36m${'a'.repeat(86)}\u001b[0m`;
    assert.equal(countRenderedRows([styled86], 80), 2);
    assert.equal(countRenderedRows([styled86], 40), 3);
    assert.equal(countRenderedRows(['short', 'line'], 80), 2);
  });

  void it('parseSelectRawChunk handles split escapes, unknown CSI sequences, and Ctrl+C', () => {
    const carry = { escBuffer: '' };
    assert.deepEqual(parseSelectRawChunk('\u001b', 3, carry), []);
    assert.equal(carry.escBuffer, '\u001b');
    assert.deepEqual(parseSelectRawChunk('[A', 3, carry), [{ kind: 'up' }]);
    assert.equal(carry.escBuffer, '');
    assert.deepEqual(parseSelectRawChunk('\u001b[1;5C3\u0003', 3, carry), [
      { kind: 'jump', index: 2 },
      { kind: 'cancel' },
    ]);
  });
});
