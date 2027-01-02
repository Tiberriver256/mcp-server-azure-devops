import type { Readable, Writable } from 'node:stream';
import { stripVTControlCharacters, styleText } from 'node:util';

export class PromptCancelledError extends Error {
  constructor(message = 'Setup cancelled by user') {
    super(message);
    this.name = 'PromptCancelledError';
  }
}

export class PromptEofError extends Error {
  constructor(message = 'Unexpected end of input') {
    super(message);
    this.name = 'PromptEofError';
  }
}

export interface TerminalInputLike extends Readable {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?: (mode: boolean) => this;
}

export interface TerminalOutputLike extends Writable {
  isTTY?: boolean;
  columns?: number;
}

export interface TerminalIO {
  readonly input: TerminalInputLike;
  readonly output: TerminalOutputLike;
  readonly error?: TerminalOutputLike;
  readonly isTTY: boolean;
  readonly noColor: boolean;
  readonly term: string;
}

export function createProcessTerminalIO(
  env: NodeJS.ProcessEnv = process.env,
): TerminalIO {
  const isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const term = (env['TERM'] ?? '').trim().toLowerCase();
  const noColor =
    Boolean(env['NO_COLOR'] !== undefined && env['NO_COLOR'] !== '') ||
    term === 'dumb' ||
    !isTTY;
  return {
    input: process.stdin,
    output: process.stdout,
    error: process.stderr,
    isTTY,
    noColor,
    term,
  };
}

export function supportsRawTtyInput(io: TerminalIO): boolean {
  return io.isTTY && typeof io.input.setRawMode === 'function';
}

export function supportsInteractiveTty(io: TerminalIO): boolean {
  return supportsRawTtyInput(io) && io.term !== 'dumb';
}

export function countRenderedRows(
  lines: readonly string[],
  columns: number,
): number {
  const width = Math.max(20, columns);
  let total = 0;
  for (const line of lines) {
    const visibleLen = stripVTControlCharacters(line).length;
    total += Math.max(1, Math.ceil(visibleLen / width));
  }
  return total;
}

export function paint(
  io: TerminalIO,
  format: Parameters<typeof styleText>[0],
  text: string,
): string {
  if (io.noColor) {
    return text;
  }
  try {
    return styleText(format, text);
  } catch {
    return text;
  }
}

export function writeLine(io: TerminalIO, line = ''): void {
  io.output.write(`${line}\n`);
}

export function writeErrorLine(io: TerminalIO, line = ''): void {
  (io.error ?? io.output).write(`${line}\n`);
}

const LINE_BREAK_RE = /\r?\n/;

/**
 * Buffered line reader over a Readable stream so piped multi-line inputs
 * never lose chunks between sequential prompts (a classic Node readline pitfall).
 */
export class LineStreamReader {
  private buffer = '';
  private ended = false;
  private errored: Error | null = null;
  private readonly pendingLines: string[] = [];
  private readonly waiters: Array<{
    resolve: (line: string | null) => void;
    reject: (err: Error) => void;
  }> = [];
  private readonly input: TerminalInputLike;
  private attached = false;

  private readonly onData = (chunk: Buffer | string): void => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    // Check for ETX (Ctrl+C) in non-raw streams too
    if (text.includes('\u0003')) {
      this.rejectAll(new PromptCancelledError());
      return;
    }
    this.buffer += text;
    let idx = this.buffer.search(LINE_BREAK_RE);
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx);
      const sepLen =
        this.buffer[idx] === '\r' && this.buffer[idx + 1] === '\n' ? 2 : 1;
      this.buffer = this.buffer.slice(idx + sepLen);
      this.enqueueLine(line);
      idx = this.buffer.search(LINE_BREAK_RE);
    }
  };

  private readonly onEnd = (): void => {
    this.ended = true;
    if (this.buffer.length > 0) {
      const trailing = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      this.enqueueLine(trailing);
    }
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.resolve(null);
    }
  };

  private readonly onError = (err: Error): void => {
    this.errored = err;
    this.rejectAll(err);
  };

  private readonly onSigint = (): void => {
    this.detach();
    this.rejectAll(new PromptCancelledError());
  };

  constructor(input: TerminalInputLike) {
    this.input = input;
  }

  private attach(): void {
    if (this.attached) {
      return;
    }
    this.attached = true;
    this.input.on('data', this.onData);
    this.input.on('end', this.onEnd);
    this.input.on('close', this.onEnd);
    this.input.on('error', this.onError);
    if (this.input === process.stdin) {
      process.on('SIGINT', this.onSigint);
    }
    if (typeof this.input.resume === 'function') {
      this.input.resume();
    }
  }

  public detach(): void {
    if (!this.attached) {
      return;
    }
    this.attached = false;
    this.input.off('data', this.onData);
    this.input.off('end', this.onEnd);
    this.input.off('close', this.onEnd);
    this.input.off('error', this.onError);
    if (this.input === process.stdin) {
      process.off('SIGINT', this.onSigint);
    }
    if (typeof this.input.pause === 'function') {
      this.input.pause();
    }
  }

  private enqueueLine(line: string): void {
    if (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.resolve(line);
    } else {
      this.pendingLines.push(line);
    }
  }

  private rejectAll(err: Error): void {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.reject(err);
    }
  }

  public async readLine(): Promise<string | null> {
    if (this.pendingLines.length > 0) {
      return this.pendingLines.shift() ?? null;
    }
    if (this.errored) {
      throw this.errored;
    }
    if (this.ended) {
      return null;
    }
    this.attach();
    return new Promise<string | null>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }
}

export interface TextPromptOptions {
  readonly message: string;
  readonly defaultValue?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly validate?: ((value: string) => string | undefined) | undefined;
}

export async function textPrompt(
  io: TerminalIO,
  reader: LineStreamReader,
  options: TextPromptOptions,
): Promise<string> {
  const hint =
    options.defaultValue !== undefined && options.defaultValue.length > 0
      ? ` ${paint(io, 'dim', `[${options.defaultValue}]`)}`
      : options.placeholder
        ? ` ${paint(io, 'dim', `(${options.placeholder})`)}`
        : '';

  while (true) {
    io.output.write(`${paint(io, 'cyan', '?')} ${options.message}${hint}: `);
    const raw = await reader.readLine();
    if (!io.isTTY) {
      io.output.write('\n');
    }
    if (raw === null) {
      if (options.defaultValue !== undefined) {
        if (io.isTTY) {
          io.output.write('\n');
        }
        return options.defaultValue;
      }
      throw new PromptEofError(`No input received for "${options.message}"`);
    }
    const trimmed = raw.trim();
    const resolved =
      trimmed.length === 0 && options.defaultValue !== undefined
        ? options.defaultValue
        : trimmed;
    const errorMsg = options.validate ? options.validate(resolved) : undefined;
    if (!errorMsg) {
      return resolved;
    }
    writeLine(io, paint(io, 'red', `  ! ${errorMsg}`));
  }
}

export interface ConfirmPromptOptions {
  readonly message: string;
  readonly defaultValue: boolean;
}

export async function confirmPrompt(
  io: TerminalIO,
  reader: LineStreamReader,
  options: ConfirmPromptOptions,
): Promise<boolean> {
  const hint = options.defaultValue ? 'Y/n' : 'y/N';
  while (true) {
    io.output.write(
      `${paint(io, 'cyan', '?')} ${options.message} ${paint(io, 'dim', `(${hint})`)}: `,
    );
    const raw = await reader.readLine();
    if (!io.isTTY) {
      io.output.write('\n');
    }
    if (raw === null) {
      return options.defaultValue;
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized === '') {
      return options.defaultValue;
    }
    if (normalized === 'y' || normalized === 'yes') {
      return true;
    }
    if (normalized === 'n' || normalized === 'no') {
      return false;
    }
    writeLine(io, paint(io, 'red', '  ! Enter y or n.'));
  }
}

export interface PasswordPromptOptions {
  readonly message: string;
  readonly validate?: (value: string) => string | undefined;
}

/**
 * Masked password input that NEVER echoes plaintext characters to output.
 * Supports raw-mode TTY (including multi-character paste, backspace, Ctrl+C,
 * Ctrl+D, CRLF) and falls back cleanly on non-TTY / TERM=dumb streams.
 */
export async function passwordPrompt(
  io: TerminalIO,
  reader: LineStreamReader,
  options: PasswordPromptOptions,
): Promise<string> {
  const useRawTty = supportsRawTtyInput(io);
  while (true) {
    io.output.write(
      `${paint(io, 'cyan', '?')} ${options.message} ${paint(io, 'dim', '(hidden)')}: `,
    );
    const value = useRawTty
      ? await readMaskedRawLine(io, reader)
      : await readPlainLineSilently(io, reader);

    const trimmed = value.trim();
    const errorMsg = options.validate ? options.validate(trimmed) : undefined;
    if (!errorMsg) {
      return trimmed;
    }
    writeLine(io, paint(io, 'red', `  ! ${errorMsg}`));
  }
}

async function readPlainLineSilently(
  io: TerminalIO,
  reader: LineStreamReader,
): Promise<string> {
  const raw = await reader.readLine();
  if (!io.isTTY) {
    io.output.write('\n');
  }
  if (raw === null) {
    throw new PromptEofError('Unexpected end of input while reading secret');
  }
  return raw;
}

function readMaskedRawLine(
  io: TerminalIO,
  reader: LineStreamReader,
): Promise<string> {
  reader.detach();
  return new Promise<string>((resolve, reject) => {
    const chars: string[] = [];
    let escState: 'none' | 'esc' | 'csi' = 'none';
    const prevRaw = Boolean(io.input.isRaw);

    const cleanup = (): void => {
      io.input.off('data', onData);
      io.input.off('end', onEnd);
      io.input.off('error', onError);
      if (typeof io.input.setRawMode === 'function') {
        try {
          io.input.setRawMode(prevRaw);
        } catch {
          // Ignore restore errors on closed streams
        }
      }
      if (typeof io.input.pause === 'function') {
        io.input.pause();
      }
    };

    const onEnd = (): void => {
      cleanup();
      io.output.write('\n');
      reject(
        new PromptEofError('Unexpected end of input while reading secret'),
      );
    };

    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string): void => {
      const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const ch of str) {
        const code = ch.codePointAt(0) ?? 0;

        // Swallow ANSI escape sequences (arrow keys, Home/End, bracketed paste markers),
        // but never let an incomplete escape swallow Ctrl+C, Ctrl+D, Enter, or a new ESC.
        if (escState === 'esc') {
          if (ch === '[' || ch === 'O') {
            escState = 'csi';
            continue;
          }
          escState = 'none';
          if (
            ch !== '\u0003' &&
            ch !== '\u0004' &&
            ch !== '\r' &&
            ch !== '\n' &&
            ch !== '\u001b'
          ) {
            continue;
          }
        }
        if (escState === 'csi') {
          if (code >= 0x40 && code <= 0x7e) {
            escState = 'none';
            continue;
          }
          if (code >= 0x20 && code <= 0x3f) {
            continue;
          }
          // Non-CSI byte (such as Ctrl+C, Ctrl+D, Enter, or new ESC): abort escape and process byte
          escState = 'none';
        }

        if (ch === '\u001b') {
          escState = 'esc';
          continue;
        }
        if (ch === '\u0003') {
          cleanup();
          io.output.write('\n');
          reject(new PromptCancelledError());
          return;
        }
        if (ch === '\u0004') {
          cleanup();
          io.output.write('\n');
          reject(new PromptEofError('Input closed with Ctrl+D'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          io.output.write('\n');
          resolve(chars.join(''));
          return;
        }
        if (ch === '\u0015') {
          if (chars.length > 0) {
            io.output.write('\b \b'.repeat(chars.length));
            chars.length = 0;
          }
          continue;
        }
        if (ch === '\u007f' || ch === '\u0008') {
          if (chars.length > 0) {
            chars.pop();
            io.output.write('\b \b');
          }
          continue;
        }
        // Ignore remaining C0 control characters
        if (code < 0x20) {
          continue;
        }
        chars.push(ch);
        io.output.write('*');
      }
    };

    if (typeof io.input.setRawMode === 'function') {
      io.input.setRawMode(true);
    }
    io.input.on('data', onData);
    io.input.on('end', onEnd);
    io.input.on('error', onError);
    if (typeof io.input.resume === 'function') {
      io.input.resume();
    }
  });
}

export interface SelectChoice<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly hint?: string;
}

export interface SelectPromptOptions<T extends string> {
  readonly message: string;
  readonly choices: readonly SelectChoice<T>[];
  readonly defaultIndex?: number;
}

/**
 * Pure keystroke reducer for interactive select menus.
 * Exported directly so fast-check property and fuzz tests can hammer every
 * possible byte sequence across terminals.
 */
export interface SelectKeyEvent {
  readonly kind: 'up' | 'down' | 'submit' | 'cancel' | 'eof' | 'jump' | 'noop';
  readonly index?: number;
}

export function parseSelectRawChunk(
  chunk: string,
  choiceCount: number,
  carry: { escBuffer: string },
): SelectKeyEvent[] {
  const events: SelectKeyEvent[] = [];
  const data = carry.escBuffer + chunk;
  carry.escBuffer = '';

  let i = 0;
  while (i < data.length) {
    const ch = data[i];
    if (ch === undefined) {
      break;
    }
    if (ch === '\u0003') {
      events.push({ kind: 'cancel' });
      i += 1;
      continue;
    }
    if (ch === '\u0004') {
      events.push({ kind: 'eof' });
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      events.push({ kind: 'submit' });
      i += 1;
      continue;
    }
    if (ch === '\u001b') {
      const remaining = data.length - i;
      if (
        remaining === 1 ||
        (remaining === 2 && (data[i + 1] === '[' || data[i + 1] === 'O'))
      ) {
        carry.escBuffer = data.slice(i);
        break;
      }
      if (data.startsWith('\u001b[A', i) || data.startsWith('\u001bOA', i)) {
        events.push({ kind: 'up' });
        i += 3;
        continue;
      }
      if (data.startsWith('\u001b[B', i) || data.startsWith('\u001bOB', i)) {
        events.push({ kind: 'down' });
        i += 3;
        continue;
      }
      // Consume unknown CSI sequence cleanly using ECMA-48 byte ranges so
      // control keys (\r, \n, Ctrl+C, Ctrl+D) are never swallowed by malformed escapes.
      if (data.startsWith('\u001b[', i)) {
        let j = 2;
        let terminated = false;
        while (j < remaining) {
          const code = data.charCodeAt(i + j);
          if (code >= 0x40 && code <= 0x7e) {
            j += 1;
            terminated = true;
            break;
          }
          if (code >= 0x20 && code <= 0x3f) {
            j += 1;
            continue;
          }
          // Malformed byte (e.g. \r, \n, Ctrl+C, ESC): stop BEFORE it so outer loop processes it
          terminated = true;
          break;
        }
        if (!terminated && remaining <= 16) {
          carry.escBuffer = data.slice(i);
          break;
        }
        i += j;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === 'k' || ch === 'K') {
      events.push({ kind: 'up' });
      i += 1;
      continue;
    }
    if (ch === 'j' || ch === 'J') {
      events.push({ kind: 'down' });
      i += 1;
      continue;
    }
    if (ch >= '1' && ch <= '9') {
      const target = Number.parseInt(ch, 10) - 1;
      if (target >= 0 && target < choiceCount) {
        events.push({ kind: 'jump', index: target });
      }
      i += 1;
      continue;
    }
    i += 1;
  }

  return events;
}

export async function selectPrompt<T extends string>(
  io: TerminalIO,
  reader: LineStreamReader,
  options: SelectPromptOptions<T>,
): Promise<T> {
  if (options.choices.length === 0) {
    throw new Error('selectPrompt requires at least one choice');
  }
  const initialIndex = Math.max(
    0,
    Math.min(options.defaultIndex ?? 0, options.choices.length - 1),
  );

  if (!supportsInteractiveTty(io)) {
    return selectWithNumberedFallback(io, reader, options, initialIndex);
  }
  return selectWithRawTty(io, reader, options, initialIndex);
}

async function selectWithNumberedFallback<T extends string>(
  io: TerminalIO,
  reader: LineStreamReader,
  options: SelectPromptOptions<T>,
  defaultIndex: number,
): Promise<T> {
  writeLine(io, `${paint(io, 'cyan', '?')} ${options.message}`);
  for (let idx = 0; idx < options.choices.length; idx += 1) {
    const choice = options.choices[idx];
    if (choice === undefined) {
      continue;
    }
    const hint = choice.hint ? ` ${paint(io, 'dim', `(${choice.hint})`)}` : '';
    writeLine(io, `  ${idx + 1}. ${choice.label}${hint}`);
  }

  while (true) {
    io.output.write(
      `Select 1-${options.choices.length} ${paint(io, 'dim', `[${defaultIndex + 1}]`)}: `,
    );
    const raw = await reader.readLine();
    if (!io.isTTY) {
      io.output.write('\n');
    }
    if (raw === null) {
      throw new PromptEofError(
        `Unexpected end of input while selecting "${options.message}"`,
      );
    }
    const trimmed = raw.trim();
    if (trimmed === '') {
      const defaultChoice = options.choices[defaultIndex];
      if (defaultChoice !== undefined) {
        return defaultChoice.value;
      }
    }
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10) - 1;
      const selected = options.choices[parsed];
      if (parsed >= 0 && selected !== undefined) {
        return selected.value;
      }
    }
    // Also allow matching choice value directly in scripted/piped runs
    const byValue = options.choices.find(
      (c) => c.value.toLowerCase() === trimmed.toLowerCase(),
    );
    if (byValue) {
      return byValue.value;
    }
    writeLine(
      io,
      paint(
        io,
        'red',
        `  ! Enter a number from 1 to ${options.choices.length}.`,
      ),
    );
  }
}

function selectWithRawTty<T extends string>(
  io: TerminalIO,
  reader: LineStreamReader,
  options: SelectPromptOptions<T>,
  initialIndex: number,
): Promise<T> {
  reader.detach();
  return new Promise<T>((resolve, reject) => {
    let cursor = initialIndex;
    let renderedLines = 0;
    const carry = { escBuffer: '' };
    const prevRaw = Boolean(io.input.isRaw);

    const render = (finalized = false): void => {
      if (renderedLines > 0) {
        io.output.write(`\u001b[${renderedLines}A\u001b[J`);
      }
      if (finalized) {
        const chosen = options.choices[cursor];
        if (chosen !== undefined) {
          io.output.write(
            `${paint(io, 'green', 'v')} ${options.message}: ${paint(io, 'bold', chosen.label)}\n`,
          );
        }
        renderedLines = 0;
        return;
      }
      const headerLine = `${paint(io, 'cyan', '?')} ${options.message} ${paint(io, 'dim', '(arrows/j/k or 1-' + String(options.choices.length) + ', Enter)')}`;
      const rowLines = options.choices.map((choice, idx) => {
        const selected = idx === cursor;
        const marker = selected ? paint(io, 'cyan', '>') : ' ';
        const label = selected
          ? paint(io, ['cyan', 'bold'], choice.label)
          : choice.label;
        const hint = choice.hint
          ? ` ${paint(io, 'dim', `(${choice.hint})`)}`
          : '';
        return `${marker} ${idx + 1}. ${label}${hint}`;
      });
      const allLines = [headerLine, ...rowLines];
      io.output.write(`${allLines.join('\n')}\n`);
      renderedLines = countRenderedRows(allLines, io.output.columns ?? 80);
    };

    const cleanup = (): void => {
      io.input.off('data', onData);
      io.input.off('end', onEnd);
      io.input.off('error', onError);
      if (typeof io.input.setRawMode === 'function') {
        try {
          io.input.setRawMode(prevRaw);
        } catch {
          // Ignore restore errors on closed streams
        }
      }
      if (typeof io.input.pause === 'function') {
        io.input.pause();
      }
    };

    const onEnd = (): void => {
      cleanup();
      reject(
        new PromptEofError(
          `Unexpected end of input while selecting "${options.message}"`,
        ),
      );
    };

    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string): void => {
      const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const events = parseSelectRawChunk(str, options.choices.length, carry);
      for (const evt of events) {
        if (evt.kind === 'cancel') {
          cleanup();
          io.output.write('\n');
          reject(new PromptCancelledError());
          return;
        }
        if (evt.kind === 'eof') {
          cleanup();
          io.output.write('\n');
          reject(new PromptEofError('Input closed with Ctrl+D'));
          return;
        }
        if (evt.kind === 'up') {
          cursor =
            (cursor - 1 + options.choices.length) % options.choices.length;
          render();
        } else if (evt.kind === 'down') {
          cursor = (cursor + 1) % options.choices.length;
          render();
        } else if (evt.kind === 'jump' && evt.index !== undefined) {
          cursor = evt.index;
          render();
        } else if (evt.kind === 'submit') {
          const chosen = options.choices[cursor];
          if (chosen !== undefined) {
            cleanup();
            render(true);
            resolve(chosen.value);
          }
          return;
        }
      }
    };

    if (typeof io.input.setRawMode === 'function') {
      io.input.setRawMode(true);
    }
    render();
    io.input.on('data', onData);
    io.input.on('end', onEnd);
    io.input.on('error', onError);
    if (typeof io.input.resume === 'function') {
      io.input.resume();
    }
  });
}
