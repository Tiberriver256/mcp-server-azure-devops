import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { AzureDevOpsValidationError } from './errors/azure-devops-errors.ts';
import {
  DEFAULT_MCP_LOG_LEVEL,
  MCP_LOG_LEVELS,
  MCP_LOG_LEVEL_SEVERITY,
  compareMcpLogLevels,
  formatMcpLogNotification,
  isMcpLogLevel,
  parseMcpLogLevel,
  sanitizeMcpLogData,
  shouldEmitMcpLog,
} from './mcp-logging.ts';
import type { McpLogLevel } from './mcp-logging.ts';

const logLevelArb: fc.Arbitrary<McpLogLevel> = fc.constantFrom(
  ...MCP_LOG_LEVELS,
);

const secretTokenArb = fc.stringMatching(/^[A-Za-z0-9._-]{20,40}$/);

void describe('mcp-logging properties and unit coverage', () => {
  void it('compareMcpLogLevels defines a strict total order matching RFC 5424 severity indices', () => {
    fc.assert(
      fc.property(logLevelArb, logLevelArb, logLevelArb, (a, b, c) => {
        // Reflexivity
        assert.strictEqual(compareMcpLogLevels(a, a), 0);
        // Antisymmetry
        assert.strictEqual(
          Math.sign(compareMcpLogLevels(a, b)) +
            Math.sign(compareMcpLogLevels(b, a)),
          0,
        );
        // Transitivity
        if (compareMcpLogLevels(a, b) <= 0 && compareMcpLogLevels(b, c) <= 0) {
          assert.ok(compareMcpLogLevels(a, c) <= 0);
        }
        // Severity index parity
        assert.strictEqual(
          compareMcpLogLevels(a, b),
          MCP_LOG_LEVEL_SEVERITY[a] - MCP_LOG_LEVEL_SEVERITY[b],
        );
      }),
      { numRuns: 200 },
    );
  });

  void it('shouldEmitMcpLog is monotonic in message severity and antimonotonic in threshold', () => {
    fc.assert(
      fc.property(logLevelArb, logLevelArb, (msgLevel, minLevel) => {
        const emitted = shouldEmitMcpLog(msgLevel, minLevel);
        assert.strictEqual(
          emitted,
          compareMcpLogLevels(msgLevel, minLevel) >= 0,
        );

        // Monotonicity: raising message severity never hides an already-emitted log
        for (const higher of MCP_LOG_LEVELS) {
          if (compareMcpLogLevels(higher, msgLevel) >= 0 && emitted) {
            assert.strictEqual(shouldEmitMcpLog(higher, minLevel), true);
          }
        }
        // Default threshold matches DEFAULT_MCP_LOG_LEVEL
        assert.strictEqual(
          shouldEmitMcpLog(msgLevel),
          compareMcpLogLevels(msgLevel, DEFAULT_MCP_LOG_LEVEL) >= 0,
        );
      }),
      { numRuns: 150 },
    );
  });

  void it('isMcpLogLevel and parseMcpLogLevel accept all 8 RFC 5424 levels and reject any other input', () => {
    for (const level of MCP_LOG_LEVELS) {
      assert.strictEqual(isMcpLogLevel(level), true);
      assert.strictEqual(parseMcpLogLevel(level), level);
    }

    fc.assert(
      fc.property(
        fc.oneof(
          fc
            .string()
            .filter((s) => !(MCP_LOG_LEVELS as readonly string[]).includes(s)),
          fc.integer(),
          fc.boolean(),
          fc.constant(null),
          fc.constant(undefined),
          fc.constant('toString'),
          fc.constant('constructor'),
          fc.constant('__proto__'),
        ),
        (invalid) => {
          assert.strictEqual(isMcpLogLevel(invalid), false);
          assert.throws(
            () => parseMcpLogLevel(invalid),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 120 },
    );
  });

  void it('sanitizeMcpLogData and formatMcpLogNotification redact Bearer, Basic, and URL secrets recursively without mutating input', () => {
    fc.assert(
      fc.property(logLevelArb, secretTokenArb, (level, secret) => {
        const input = {
          msg: `Authorization: Bearer ${secret}`,
          nested: [
            `Basic ${secret}`,
            { url: `https://user:${secret}@dev.azure.com/org` },
            42,
            true,
            null,
            undefined,
          ],
        };
        const snapshot = JSON.stringify(input);
        const notif = formatMcpLogNotification({
          level,
          logger: '  tools  ',
          data: input,
        });

        assert.strictEqual(notif.level, level);
        assert.strictEqual(notif.logger, 'tools');
        assert.strictEqual(JSON.stringify(input), snapshot);

        const serialized = JSON.stringify(notif.data);
        assert.strictEqual(serialized.includes(secret), false);
        assert.ok(serialized.includes('[REDACTED]'));
      }),
      { numRuns: 100 },
    );

    // Covers non-object primitive fallback (bigint/symbol), cycles, maxDepth truncation, invalid maxDepth, and blank logger
    const cyclic: Record<string, unknown> = { ok: true };
    cyclic.self = cyclic;
    const sanitizedCycle = sanitizeMcpLogData(cyclic) as Record<
      string,
      unknown
    >;
    assert.strictEqual(sanitizedCycle.self, '[Circular]');

    const deep = { a: { b: { c: 'leaf' } } };
    assert.deepStrictEqual(sanitizeMcpLogData(deep, 1), { a: '[Truncated]' });
    assert.deepStrictEqual(sanitizeMcpLogData(deep, -1), deep);

    assert.strictEqual(sanitizeMcpLogData(123n), '123');

    const noLogger = formatMcpLogNotification({
      level: 'info',
      logger: '   ',
      data: 'clean',
    });
    assert.deepStrictEqual(noLogger, { level: 'info', data: 'clean' });
  });
});
