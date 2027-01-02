import { AzureDevOpsError } from '../errors/index.ts';

export const DEFAULT_MAX_STREAM_BYTES = 25 * 1024 * 1024; // 25 MiB
export const DEFAULT_HTTP_ERROR_SNIPPET_BYTES = 8192; // 8 KiB

/**
 * Typed error raised when a stream exceeds its configured maximum byte limit.
 */
export class StreamSizeLimitError extends AzureDevOpsError {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Stream exceeded maximum allowed size of ${maxBytes} bytes`);
    this.name = 'StreamSizeLimitError';
    this.maxBytes = maxBytes;
  }
}

function isDestroyableStream(value: unknown): value is { destroy: () => void } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'destroy' in value &&
    typeof value.destroy === 'function'
  );
}

/**
 * Read a NodeJS.ReadableStream into a single Buffer with an optional byte cap
 * to prevent unbounded memory allocation on oversized responses.
 * Rejects cleanly if the stream errors or closes prematurely before emitting `end`.
 */
export async function streamToBuffer(
  stream: NodeJS.ReadableStream,
  maxBytes: number = DEFAULT_MAX_STREAM_BYTES,
): Promise<Buffer> {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new RangeError(
      `maxBytes must be a non-negative finite number (received ${String(maxBytes)})`,
    );
  }
  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      if (isDestroyableStream(stream)) {
        stream.destroy();
      }
      reject(err);
    };

    stream.on('data', (chunk: Buffer | Uint8Array | string) => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        fail(new StreamSizeLimitError(maxBytes));
        return;
      }
      chunks.push(buf);
    });

    stream.on('error', (err: unknown) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    stream.on('end', () => {
      if (settled) {
        return;
      }
      settled = true;
      const [singleChunk] = chunks;
      resolve(
        chunks.length === 1 && singleChunk !== undefined
          ? singleChunk
          : Buffer.concat(chunks, totalBytes),
      );
    });

    stream.on('close', () => {
      if (!settled) {
        fail(new AzureDevOpsError('Stream closed prematurely before end'));
      }
    });
  });
}

/**
 * Read a NodeJS.ReadableStream into a UTF-8 string with an optional byte cap.
 */
export async function streamToString(
  stream: NodeJS.ReadableStream,
  maxBytes: number = DEFAULT_MAX_STREAM_BYTES,
): Promise<string> {
  const buffer = await streamToBuffer(stream, maxBytes);
  return buffer.toString('utf8');
}

async function readBoundedErrorSnippet(
  stream: NodeJS.ReadableStream,
  maxBytes: number,
): Promise<string> {
  return await new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      const [singleChunk] = chunks;
      const buf =
        chunks.length === 1 && singleChunk !== undefined
          ? singleChunk
          : Buffer.concat(chunks, totalBytes);
      resolve(buf.toString('utf8'));
    };

    stream.on('data', (chunk: Buffer | Uint8Array | string) => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - totalBytes;
      if (remaining > 0) {
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        chunks.push(slice);
        totalBytes += slice.length;
      }
      if (totalBytes >= maxBytes) {
        if (isDestroyableStream(stream)) {
          stream.destroy();
        }
        finish();
      }
    });

    stream.on('end', finish);
    stream.on('close', finish);
    stream.on('error', finish);
  });
}

function extractHttpErrorMessage(
  snippet: string,
  statusCode: number,
  statusMessage?: string,
): string {
  const trimmed = snippet.trim();
  if (trimmed.length > 0) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'message' in parsed
      ) {
        const rawMessage = parsed.message;
        if (typeof rawMessage === 'string') {
          const msg = rawMessage.trim();
          if (msg.length > 0) {
            return msg;
          }
        }
      }
    } catch {
      // Fall through to raw text snippet when body is not JSON.
    }
    return trimmed.slice(0, 512);
  }
  if (typeof statusMessage === 'string' && statusMessage.trim().length > 0) {
    return `HTTP ${statusCode} ${statusMessage.trim()}`;
  }
  return `HTTP ${statusCode}`;
}

/**
 * Verify that an HTTP response stream (such as `http.IncomingMessage` returned
 * by Azure DevOps Node SDK raw-stream methods) carries a 2xx `statusCode` (or
 * no `statusCode` property for non-HTTP streams).
 *
 * When the stream carries a non-2xx `statusCode`, reads a bounded error snippet,
 * destroys the stream if needed, extracts any JSON `{ message }` field, and
 * throws an Error carrying `statusCode`.
 */
export async function assertHttpStreamOk(
  stream: NodeJS.ReadableStream,
): Promise<void> {
  const httpStream = stream as NodeJS.ReadableStream & {
    statusCode?: unknown;
    statusMessage?: unknown;
  };
  const statusCode = httpStream.statusCode;

  if (
    typeof statusCode === 'number' &&
    (statusCode < 200 || statusCode >= 300)
  ) {
    const snippet = await readBoundedErrorSnippet(
      stream,
      DEFAULT_HTTP_ERROR_SNIPPET_BYTES,
    );
    if (isDestroyableStream(stream)) {
      stream.destroy();
    }
    const statusMessage =
      typeof httpStream.statusMessage === 'string'
        ? httpStream.statusMessage
        : undefined;
    const message = extractHttpErrorMessage(snippet, statusCode, statusMessage);
    throw Object.assign(new Error(message), { statusCode });
  }
}

/**
 * Read an HTTP response stream (such as `http.IncomingMessage` returned by
 * `GitApi.getBlobContent()`) into a Buffer.
 *
 * Rejects non-2xx HTTP streams via `assertHttpStreamOk` before buffering.
 */
export async function readHttpStreamToBuffer(
  stream: NodeJS.ReadableStream,
  maxBytes: number = DEFAULT_MAX_STREAM_BYTES,
): Promise<Buffer> {
  await assertHttpStreamOk(stream);
  return await streamToBuffer(stream, maxBytes);
}

/**
 * Read an HTTP response stream (such as `http.IncomingMessage` returned by
 * `GitApi.getItemContent()`) into a UTF-8 string.
 *
 * Rejects non-2xx HTTP streams via `assertHttpStreamOk` before buffering.
 */
export async function readHttpStreamToString(
  stream: NodeJS.ReadableStream,
  maxBytes: number = DEFAULT_MAX_STREAM_BYTES,
): Promise<string> {
  const buffer = await readHttpStreamToBuffer(stream, maxBytes);
  return buffer.toString('utf8');
}

/**
 * Heuristic check for binary content (presence of NUL bytes in the leading window).
 */
export function isLikelyBinaryBuffer(buffer: Buffer): boolean {
  const sampleLength = Math.min(buffer.length, 8192);
  for (let i = 0; i < sampleLength; i++) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}
