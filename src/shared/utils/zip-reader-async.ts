import { inflateRaw } from 'node:zlib';
import { AzureDevOpsError } from '../errors/azure-devops-errors.ts';
import {
  DEFAULT_MAX_ZIP_ENTRY_BYTES,
  extractZipEntrySlice,
} from './zip-reader.ts';
import type { ZipEntryMeta } from './zip-reader.ts';

function inflateRawAsync(
  data: Buffer,
  maxOutputLength: number,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    inflateRaw(data, { maxOutputLength }, (error, result) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(result);
    });
  });
}

/**
 * Asynchronous ZIP entry reader that delegates entry bounds and security checks
 * to pure `extractZipEntrySlice` and offloads DEFLATE decompression onto Node's
 * libuv threadpool via callback-based `node:zlib.inflateRaw`.
 */
export async function readZipEntryBufferAsync(
  data: Buffer | Uint8Array | ArrayBuffer,
  entry: ZipEntryMeta,
  maxBytes: number = DEFAULT_MAX_ZIP_ENTRY_BYTES,
): Promise<Buffer> {
  const extracted = extractZipEntrySlice(data, entry, maxBytes);

  if (extracted.kind === 'directory') {
    return Buffer.alloc(0);
  }

  if (extracted.kind === 'stored') {
    return Buffer.from(extracted.data);
  }

  try {
    // Node's zlib.inflateRaw requires integer maxOutputLength >= 1; for 0,
    // inflate with a 1-byte cap and reject if output is non-empty.
    const inflated = await inflateRawAsync(
      extracted.data,
      Math.max(1, extracted.maxAllowedBytes),
    );
    if (inflated.length > extracted.maxAllowedBytes) {
      throw new AzureDevOpsError(
        `ZIP entry '${entry.name}' exceeds maximum allowed size of ${extracted.maxAllowedBytes} bytes`,
      );
    }
    return inflated;
  } catch (error) {
    if (error instanceof AzureDevOpsError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new AzureDevOpsError(
      `Failed to decompress ZIP entry '${entry.name}': ${message}`,
    );
  }
}

/**
 * Asynchronous UTF-8 text reader for a ZIP entry.
 */
export async function readZipEntryTextAsync(
  data: Buffer | Uint8Array | ArrayBuffer,
  entry: ZipEntryMeta,
  maxBytes: number = DEFAULT_MAX_ZIP_ENTRY_BYTES,
): Promise<string> {
  const buffer = await readZipEntryBufferAsync(data, entry, maxBytes);
  return buffer.toString('utf8');
}
