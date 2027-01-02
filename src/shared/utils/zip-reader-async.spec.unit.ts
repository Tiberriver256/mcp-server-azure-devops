import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { AzureDevOpsError } from '../errors/index.ts';
import { buildTestZip } from '../test/zip-builder.ts';
import { extractZipEntrySlice, readZipArchive } from './zip-reader.ts';
import type { ZipEntryMeta } from './zip-reader.ts';
import {
  readZipEntryBufferAsync,
  readZipEntryTextAsync,
} from './zip-reader-async.ts';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function firstEntry(zip: ReturnType<typeof readZipArchive>): ZipEntryMeta {
  const entry = zip.entries[0];
  assert.ok(entry !== undefined);
  return entry;
}

interface CustomZipOptions {
  name: string;
  data: Buffer;
  method?: number;
  flags?: number;
  useDataDescriptor?: boolean;
  useZip64?: boolean;
  spoofedUncompressedSize?: number;
  eocdComment?: string;
  rawCompressedOverride?: Buffer;
}

function buildCustomZip(opts: CustomZipOptions): Buffer {
  const method = opts.method ?? 8;
  const nameBuf = Buffer.from(opts.name, 'utf8');
  const compressed =
    opts.rawCompressedOverride ??
    (method === 8 ? deflateRawSync(opts.data) : opts.data);
  const crc = crc32(opts.data);
  const flags =
    (opts.flags ?? 0x0800) | (opts.useDataDescriptor ? 0x0008 : 0x0000);
  const reportedUncompressed = opts.spoofedUncompressedSize ?? opts.data.length;

  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(opts.useZip64 ? 45 : 20, 4);
  lfh.writeUInt16LE(flags, 6);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(opts.useDataDescriptor ? 0 : crc, 14);
  lfh.writeUInt32LE(opts.useDataDescriptor ? 0 : compressed.length, 18);
  lfh.writeUInt32LE(opts.useDataDescriptor ? 0 : reportedUncompressed, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);
  nameBuf.copy(lfh, 30);

  const dataDescriptor = opts.useDataDescriptor
    ? (() => {
        const dd = Buffer.alloc(16);
        dd.writeUInt32LE(0x08074b50, 0);
        dd.writeUInt32LE(crc, 4);
        dd.writeUInt32LE(compressed.length, 8);
        dd.writeUInt32LE(reportedUncompressed, 12);
        return dd;
      })()
    : Buffer.alloc(0);

  const localPart = Buffer.concat([lfh, compressed, dataDescriptor]);
  const cdOffset = localPart.length;

  const zip64Extra = opts.useZip64
    ? (() => {
        const extra = Buffer.alloc(4 + 24);
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(24, 2);
        extra.writeBigUInt64LE(BigInt(reportedUncompressed), 4);
        extra.writeBigUInt64LE(BigInt(compressed.length), 12);
        extra.writeBigUInt64LE(0n, 20);
        return extra;
      })()
    : Buffer.alloc(0);

  const cdh = Buffer.alloc(46 + nameBuf.length + zip64Extra.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(opts.useZip64 ? 45 : 20, 4);
  cdh.writeUInt16LE(opts.useZip64 ? 45 : 20, 6);
  cdh.writeUInt16LE(flags, 8);
  cdh.writeUInt16LE(method, 10);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(opts.useZip64 ? 0xffffffff : compressed.length, 20);
  cdh.writeUInt32LE(opts.useZip64 ? 0xffffffff : reportedUncompressed, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt16LE(zip64Extra.length, 30);
  cdh.writeUInt16LE(0, 32);
  cdh.writeUInt32LE(opts.useZip64 ? 0xffffffff : 0, 42);
  nameBuf.copy(cdh, 46);
  zip64Extra.copy(cdh, 46 + nameBuf.length);

  let zip64Trailer = Buffer.alloc(0);
  if (opts.useZip64) {
    const zip64EocdOffset = cdOffset + cdh.length;
    const zip64Eocd = Buffer.alloc(56);
    zip64Eocd.writeUInt32LE(0x06064b50, 0);
    zip64Eocd.writeBigUInt64LE(44n, 4);
    zip64Eocd.writeUInt16LE(45, 12);
    zip64Eocd.writeUInt16LE(45, 14);
    zip64Eocd.writeBigUInt64LE(1n, 24);
    zip64Eocd.writeBigUInt64LE(1n, 32);
    zip64Eocd.writeBigUInt64LE(BigInt(cdh.length), 40);
    zip64Eocd.writeBigUInt64LE(BigInt(cdOffset), 48);

    const zip64Locator = Buffer.alloc(20);
    zip64Locator.writeUInt32LE(0x07064b50, 0);
    zip64Locator.writeUInt32LE(0, 4);
    zip64Locator.writeBigUInt64LE(BigInt(zip64EocdOffset), 8);
    zip64Locator.writeUInt32LE(1, 16);

    zip64Trailer = Buffer.concat([zip64Eocd, zip64Locator]);
  }

  const commentBuf = Buffer.from(opts.eocdComment ?? '', 'utf8');
  const eocd = Buffer.alloc(22 + commentBuf.length);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(opts.useZip64 ? 0xffff : 1, 8);
  eocd.writeUInt16LE(opts.useZip64 ? 0xffff : 1, 10);
  eocd.writeUInt32LE(opts.useZip64 ? 0xffffffff : cdh.length, 12);
  eocd.writeUInt32LE(opts.useZip64 ? 0xffffffff : cdOffset, 16);
  eocd.writeUInt16LE(commentBuf.length, 20);
  commentBuf.copy(eocd, 22);

  return Buffer.concat([localPart, cdh, zip64Trailer, eocd]);
}

function captureSyncError(fn: () => unknown): AzureDevOpsError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof AzureDevOpsError);
    return error;
  }
  assert.fail('Expected synchronous function to throw AzureDevOpsError');
}

async function captureAsyncError(
  fn: () => Promise<unknown>,
): Promise<AzureDevOpsError> {
  try {
    await fn();
  } catch (error) {
    assert.ok(error instanceof AzureDevOpsError);
    return error;
  }
  assert.fail('Expected asynchronous function to reject with AzureDevOpsError');
}

void describe('zip-reader-async parity & event-loop behavior', () => {
  void it('matches sync readEntryBuffer and readEntryText across stored, DEFLATE, ZIP64, directory, and zero-byte entries', async () => {
    const multiZip = buildTestZip([
      { name: 'logs/', content: '', isDirectory: true },
      { name: 'logs/stored.txt', content: 'stored UTF-8 café', method: 0 },
      {
        name: 'logs/deflated.txt',
        content: 'deflated UTF-8 日本語',
        method: 8,
      },
      { name: 'logs/empty-stored.txt', content: '', method: 0 },
      { name: 'logs/empty-deflate.txt', content: '', method: 8 },
    ]);
    const zip = readZipArchive(multiZip);

    for (const entry of zip.entries) {
      const syncBuf = zip.readEntryBuffer(entry);
      const asyncBuf = await readZipEntryBufferAsync(multiZip, entry);
      assert.deepStrictEqual(asyncBuf, syncBuf);

      const syncText = zip.readEntryText(entry);
      const asyncText = await readZipEntryTextAsync(multiZip, entry);
      assert.strictEqual(asyncText, syncText);
    }

    // Stored entries must return a fresh copy so mutations do not corrupt the archive buffer
    const storedEntry = zip.findEntry('logs/stored.txt');
    assert.ok(storedEntry !== undefined);
    const snapshot = Buffer.from(multiZip);
    const storedCopy = await readZipEntryBufferAsync(multiZip, storedEntry);
    storedCopy.fill(0x58);
    assert.deepStrictEqual(multiZip, snapshot);

    // ZIP64 archive parity
    const zip64Payload = 'ZIP64 async content with UTF-8 résumé';
    const zip64Buf = buildCustomZip({
      name: 'reports/summary.txt',
      data: Buffer.from(zip64Payload, 'utf8'),
      useZip64: true,
    });
    const zip64 = readZipArchive(zip64Buf);
    const zip64Entry = firstEntry(zip64);
    assert.strictEqual(
      await readZipEntryTextAsync(zip64Buf, zip64Entry),
      zip64.readEntryText(zip64Entry),
    );
  });

  void it('matches sync maxBytes === 0, negative/NaN limits, oversized entries, and lying-header zip bombs', async () => {
    const emptyDeflateBuf = buildCustomZip({
      name: 'empty.txt',
      data: Buffer.alloc(0),
      method: 8,
    });
    const emptyZip = readZipArchive(emptyDeflateBuf);
    const emptyEntry = firstEntry(emptyZip);
    assert.deepStrictEqual(
      await readZipEntryBufferAsync(emptyDeflateBuf, emptyEntry, 0),
      Buffer.alloc(0),
    );

    // Non-empty deflated entry with spoofed uncompressedSize=0 and maxBytes=0
    const nonEmptyZeroBuf = buildCustomZip({
      name: 'onebyte.txt',
      data: Buffer.from('x', 'utf8'),
      method: 8,
      spoofedUncompressedSize: 0,
    });
    const nonEmptyZeroZip = readZipArchive(nonEmptyZeroBuf);
    const nonEmptyZeroEntry = firstEntry(nonEmptyZeroZip);
    const syncZeroErr = captureSyncError(() =>
      nonEmptyZeroZip.readEntryBuffer(nonEmptyZeroEntry, 0),
    );
    const asyncZeroErr = await captureAsyncError(() =>
      readZipEntryBufferAsync(nonEmptyZeroBuf, nonEmptyZeroEntry, 0),
    );
    assert.strictEqual(asyncZeroErr.message, syncZeroErr.message);

    // Negative and NaN maxBytes
    for (const invalidLimit of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const syncErr = captureSyncError(() =>
        emptyZip.readEntryBuffer(emptyEntry, invalidLimit),
      );
      const asyncErr = await captureAsyncError(() =>
        readZipEntryBufferAsync(emptyDeflateBuf, emptyEntry, invalidLimit),
      );
      assert.strictEqual(asyncErr.message, syncErr.message);
    }

    // Declared uncompressedSize > maxBytes
    const normalBuf = buildCustomZip({
      name: 'large.txt',
      data: Buffer.alloc(2048, 0x61),
      method: 8,
    });
    const normalZip = readZipArchive(normalBuf);
    const normalEntry = firstEntry(normalZip);
    const syncDeclaredErr = captureSyncError(() =>
      normalZip.readEntryBuffer(normalEntry, 1024),
    );
    const asyncDeclaredErr = await captureAsyncError(() =>
      readZipEntryBufferAsync(normalBuf, normalEntry, 1024),
    );
    assert.strictEqual(asyncDeclaredErr.message, syncDeclaredErr.message);

    // Lying-header zip bomb (spoofed uncompressedSize=16, actual inflated=64 KiB)
    const bombBuf = buildCustomZip({
      name: 'bomb.txt',
      data: Buffer.alloc(64 * 1024, 0x41),
      method: 8,
      spoofedUncompressedSize: 16,
    });
    const bombZip = readZipArchive(bombBuf);
    const bombEntry = firstEntry(bombZip);
    const syncBombErr = captureSyncError(() =>
      bombZip.readEntryBuffer(bombEntry, 1024),
    );
    const asyncBombErr = await captureAsyncError(() =>
      readZipEntryBufferAsync(bombBuf, bombEntry, 1024),
    );
    assert.strictEqual(asyncBombErr.message, syncBombErr.message);

    // Stored entry with spoofed uncompressedSize=0 but compressedSize > maxBytes
    const spoofedStoredBuf = buildCustomZip({
      name: 'spoofed-stored.txt',
      data: Buffer.from('abcdef', 'utf8'),
      method: 0,
      spoofedUncompressedSize: 0,
    });
    const spoofedStoredZip = readZipArchive(spoofedStoredBuf);
    const spoofedStoredEntry = firstEntry(spoofedStoredZip);
    const syncStoredErr = captureSyncError(() =>
      spoofedStoredZip.readEntryBuffer(spoofedStoredEntry, 2),
    );
    const asyncStoredErr = await captureAsyncError(() =>
      readZipEntryBufferAsync(spoofedStoredBuf, spoofedStoredEntry, 2),
    );
    assert.strictEqual(asyncStoredErr.message, syncStoredErr.message);
  });

  void it('matches sync errors for corrupted DEFLATE streams, unsupported methods, and out-of-bounds headers', async () => {
    const corruptDeflateBuf = buildCustomZip({
      name: 'corrupt.txt',
      data: Buffer.from('hello', 'utf8'),
      method: 8,
      rawCompressedOverride: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]),
    });
    const corruptZip = readZipArchive(corruptDeflateBuf);
    const corruptEntry = firstEntry(corruptZip);
    const syncCorruptErr = captureSyncError(() =>
      corruptZip.readEntryBuffer(corruptEntry),
    );
    const asyncCorruptErr = await captureAsyncError(() =>
      readZipEntryBufferAsync(corruptDeflateBuf, corruptEntry),
    );
    assert.strictEqual(asyncCorruptErr.message, syncCorruptErr.message);

    const unsupportedMethodBuf = buildCustomZip({
      name: 'bzip2.txt',
      data: Buffer.from('hello', 'utf8'),
      method: 12,
    });
    const unsupportedZip = readZipArchive(unsupportedMethodBuf);
    const unsupportedEntry = firstEntry(unsupportedZip);
    const syncMethodErr = captureSyncError(() =>
      unsupportedZip.readEntryBuffer(unsupportedEntry),
    );
    const asyncMethodErr = await captureAsyncError(() =>
      readZipEntryBufferAsync(unsupportedMethodBuf, unsupportedEntry),
    );
    assert.strictEqual(asyncMethodErr.message, syncMethodErr.message);

    const badOffsetEntry: ZipEntryMeta = {
      name: 'oob.txt',
      isDirectory: false,
      compressedSize: 4,
      uncompressedSize: 4,
      compressionMethod: 0,
      localHeaderOffset: 999999,
    };
    const syncOobErr = captureSyncError(() =>
      extractZipEntrySlice(corruptDeflateBuf, badOffsetEntry),
    );
    const asyncOobErr = await captureAsyncError(() =>
      readZipEntryBufferAsync(corruptDeflateBuf, badOffsetEntry),
    );
    assert.strictEqual(asyncOobErr.message, syncOobErr.message);
  });

  void it('keeps the event loop responsive while inflating a multi-MiB DEFLATE entry', async () => {
    const targetBytes = 10 * 1024 * 1024;
    const chunk =
      '2026-12-25T16:00:00.000Z [INFO] pipeline-step=build job=linux-x64 status=ok\n';
    const payload = Buffer.from(
      chunk.repeat(Math.ceil(targetBytes / chunk.length)).slice(0, targetBytes),
      'utf8',
    );
    const archiveBuf = buildTestZip([
      { name: 'logs/build.log', content: payload, method: 8 },
    ]);
    const zip = readZipArchive(archiveBuf);
    const entry = firstEntry(zip);

    // Inflate multiple entries concurrently on the libuv threadpool while
    // counting event-loop check-phase turns (deterministic across fast/slow CPUs
    // unlike a fixed 5ms setInterval timer).
    let immediateTurns = 0;
    let done = false;
    let handle: NodeJS.Immediate | undefined;
    const scheduleImmediate = (): void => {
      if (done) {
        return;
      }
      handle = setImmediate(() => {
        if (!done) {
          immediateTurns += 1;
          scheduleImmediate();
        }
      });
    };

    try {
      scheduleImmediate();
      const results = await Promise.all([
        readZipEntryTextAsync(archiveBuf, entry, targetBytes),
        readZipEntryTextAsync(archiveBuf, entry, targetBytes),
      ]);
      for (const text of results) {
        assert.strictEqual(text.length, targetBytes);
      }
      assert.ok(
        immediateTurns >= 1,
        `Expected event-loop setImmediate turns while inflateRaw executes on the libuv threadpool, saw ${immediateTurns}`,
      );
    } finally {
      done = true;
      if (handle !== undefined) {
        clearImmediate(handle);
      }
    }
  });
});
