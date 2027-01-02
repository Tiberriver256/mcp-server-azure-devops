import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { parseFileRootUri, parseFileRootUris } from './workspace-roots.ts';

const segmentArb = fc
  .stringMatching(/^[A-Za-z0-9 _.-]{1,18}$/)
  .filter((s) => s !== '.' && s !== '..' && s.trim().length > 0);

const driveLetterArb = fc.constantFrom(
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'.split(''),
);

void describe('workspace-roots property tests', () => {
  void it('round-trips arbitrary POSIX file:// URIs with spaces and special segments safely', async () => {
    await fc.assert(
      fc.property(
        fc.array(segmentArb, { minLength: 1, maxLength: 5 }),
        fc.constantFrom('', 'localhost'),
        (segments, host) => {
          const encodedPath = segments
            .map((seg) => encodeURIComponent(seg))
            .join('/');
          const uri = `file://${host}/${encodedPath}`;
          const parsed = parseFileRootUri(uri);
          assert.strictEqual(parsed, `/${segments.join('/')}`);
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('round-trips arbitrary Windows drive file:// URIs safely', async () => {
    await fc.assert(
      fc.property(
        driveLetterArb,
        fc.array(segmentArb, { minLength: 1, maxLength: 4 }),
        fc.constantFrom('', 'localhost'),
        (drive, segments, host) => {
          const encodedPath = segments
            .map((seg) => encodeURIComponent(seg))
            .join('/');
          const uri = `file://${host}/${drive}:/${encodedPath}`;
          const parsed = parseFileRootUri(uri);
          assert.strictEqual(parsed, `${drive}:/${segments.join('/')}`);
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('always rejects non-file schemes, remote hosts, query/hash suffixes, and control bytes', async () => {
    const nonFileSchemeArb = fc.constantFrom(
      'http',
      'https',
      'ado',
      'ftp',
      'ssh',
      'data',
    );
    const remoteHostArb = fc
      .stringMatching(/^[a-z][a-z0-9-]{1,12}\.[a-z]{2,5}$/)
      .filter((h) => h !== 'localhost');
    const controlCharArb = fc
      .oneof(
        fc.integer({ min: 0x00, max: 0x1f }),
        fc.integer({ min: 0x7f, max: 0x9f }),
      )
      .map((code) => String.fromCharCode(code));

    await fc.assert(
      fc.property(
        nonFileSchemeArb,
        remoteHostArb,
        segmentArb,
        controlCharArb,
        (scheme, host, seg, ctrl) => {
          assert.strictEqual(
            parseFileRootUri(`${scheme}://${host}/${encodeURIComponent(seg)}`),
            undefined,
          );
          assert.strictEqual(
            parseFileRootUri(`file://${host}/${encodeURIComponent(seg)}`),
            undefined,
          );
          assert.strictEqual(
            parseFileRootUri(`file:////${host}/${encodeURIComponent(seg)}`),
            undefined,
          );
          assert.strictEqual(
            parseFileRootUri(`file:///tmp/${seg}${ctrl}x`),
            undefined,
          );
          assert.strictEqual(
            parseFileRootUri(`file:///tmp/${encodeURIComponent(seg)}?query=1`),
            undefined,
          );
          assert.strictEqual(
            parseFileRootUri(`file:///tmp/${encodeURIComponent(seg)}#fragment`),
            undefined,
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('parseFileRootUris never emits duplicate paths across arbitrary root lists', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            segmentArb.map((seg) => ({
              uri: `file:///work/${encodeURIComponent(seg)}`,
            })),
            segmentArb.map((seg) => ({
              uri: `file:///C:/work/${encodeURIComponent(seg)}/`,
            })),
            fc.string({ minLength: 0, maxLength: 30 }).map((uri) => ({ uri })),
          ),
          { minLength: 0, maxLength: 20 },
        ),
        (roots) => {
          const parsed = parseFileRootUris(roots);
          assert.strictEqual(new Set(parsed).size, parsed.length);
        },
      ),
      { numRuns: 150 },
    );
  });
});
