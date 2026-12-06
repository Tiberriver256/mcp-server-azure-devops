import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { probeAzureDevOpsWithPat } from '../../src/cli/probe.ts';
import {
  AzureDevOpsError,
  AzureDevOpsRateLimitError,
  formatErrorForMcpResponse,
} from '../../src/shared/errors/index.ts';
import {
  createHttpClient,
  mapHttpErrorToAzureDevOpsError,
} from '../../src/shared/http/http-client.ts';
import { startStreamableHttpServer } from '../../src/transport/http.ts';

function runTc(args: string[]): void {
  execFileSync('tc', args, { stdio: 'pipe' });
}

function clearNetem(): void {
  try {
    runTc(['qdisc', 'del', 'dev', 'lo', 'root']);
  } catch {
    // Ignore when no root qdisc is attached.
  }
}

function setNetem(profile: string): void {
  clearNetem();
  runTc([
    'qdisc',
    'add',
    'dev',
    'lo',
    'root',
    'netem',
    ...profile.split(/\s+/),
  ]);
}

function probeNetemSupport(): boolean {
  if (process.platform !== 'linux') {
    return false;
  }
  try {
    execFileSync('ip', ['link', 'set', 'lo', 'up'], { stdio: 'pipe' });
    setNetem('delay 1ms');
    clearNetem();
    return true;
  } catch {
    return false;
  }
}

const HAS_NETEM = probeNetemSupport();

void describe('Linux kernel tc netem network-impairment chaos suite', () => {
  afterEach(() => {
    if (HAS_NETEM) {
      clearNetem();
    }
  });

  void it(
    'probeAzureDevOpsWithPat reports a network error (never fake non-JSON redirect) on mid-body timeout under netem',
    { skip: !HAS_NETEM && 'Requires Linux netem inside unshare -rn' },
    async () => {
      const secretPat = 'netem-secret-pat-001';
      const srv = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"value":[');
        const timer = setTimeout(() => {
          try {
            res.end(']}');
          } catch {
            // Connection already closed on client timeout.
          }
        }, 2_000);
        timer.unref();
      });
      await new Promise<void>((resolveListen) => {
        srv.listen(0, '127.0.0.1', () => {
          resolveListen();
        });
      });
      const { port } = srv.address() as AddressInfo;

      try {
        setNetem('delay 10ms loss 5%');
        const result = await probeAzureDevOpsWithPat({
          orgUrl: `http://127.0.0.1:${port}/DefaultCollection`,
          pat: secretPat,
          preferredApiVersion: '7.0',
          timeoutMs: 250,
        });
        assert.equal(result.ok, false);
        assert.match(result.reason, /^Network error contacting/i);
        assert.doesNotMatch(result.reason, /non-JSON/i);
        assert.ok(!result.reason.includes(secretPat));
      } finally {
        clearNetem();
        srv.closeAllConnections();
        await new Promise<void>((resolveClose) => {
          srv.close(() => {
            resolveClose();
          });
        });
      }
    },
  );

  void it(
    'HttpClient completes concurrent requests and enforces maxResponseBytes under netem loss, jitter, reorder, and duplication',
    { skip: !HAS_NETEM && 'Requires Linux netem inside unshare -rn' },
    async () => {
      const secret = 'NETEM_BEARER_SECRET_XYZ';
      const srv = createServer((req, res) => {
        if (req.url?.includes('/ok')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ ok: true, url: req.url, pad: 'a'.repeat(4096) }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(Buffer.alloc(128 * 1024, 0x41));
      });
      await new Promise<void>((resolveListen) => {
        srv.listen(0, '127.0.0.1', () => {
          resolveListen();
        });
      });
      const { port } = srv.address() as AddressInfo;

      try {
        setNetem('delay 15ms 10ms loss 10% reorder 20% 50% duplicate 5%');
        const client = createHttpClient({ defaultTimeoutMs: 8_000 });
        const responses = await Promise.all(
          Array.from({ length: 6 }, (_, i) =>
            client.get<{ ok: boolean }>(`http://127.0.0.1:${port}/ok?i=${i}`, {
              headers: { Authorization: `Bearer ${secret}` },
            }),
          ),
        );
        for (const r of responses) {
          assert.equal(r.status, 200);
          assert.equal(r.data.ok, true);
        }

        await assert.rejects(
          () =>
            client.get<ArrayBuffer>(`http://127.0.0.1:${port}/big`, {
              maxResponseBytes: 8_192,
              responseType: 'arraybuffer',
              headers: { Authorization: `Bearer ${secret}` },
            }),
          (err: unknown) => {
            assert.ok(err instanceof AzureDevOpsError);
            assert.ok(!err.message.includes(secret));
            return true;
          },
        );
      } finally {
        clearNetem();
        srv.closeAllConnections();
        await new Promise<void>((resolveClose) => {
          srv.close(() => {
            resolveClose();
          });
        });
      }
    },
  );

  void it(
    'HttpClient rejects HTTP 200 truncated JSON bodies instead of silently returning raw strings under netem',
    { skip: !HAS_NETEM && 'Requires Linux netem inside unshare -rn' },
    async () => {
      const srv = net.createServer((socket) => {
        socket.once('data', () => {
          socket.end(
            'HTTP/1.0 200 OK\r\n' +
              'Content-Type: application/json\r\n' +
              'Connection: close\r\n\r\n' +
              '{"count":2,"value":[{"id":1,"name":"trunc',
          );
        });
      });
      await new Promise<void>((resolveListen) => {
        srv.listen(0, '127.0.0.1', () => {
          resolveListen();
        });
      });
      const { port } = srv.address() as AddressInfo;

      try {
        setNetem('delay 10ms');
        const client = createHttpClient({ defaultTimeoutMs: 3_000 });
        await assert.rejects(
          () =>
            client.get(`http://127.0.0.1:${port}/truncated`, {
              responseType: 'json',
            }),
          /Invalid JSON response/i,
        );
      } finally {
        clearNetem();
        await new Promise<void>((resolveClose) => {
          srv.close(() => {
            resolveClose();
          });
        });
      }
    },
  );

  void it(
    'Streamable HTTP server survives abrupt mid-body TCP resets and serves concurrent MCP calls under netem',
    { skip: !HAS_NETEM && 'Requires Linux netem inside unshare -rn' },
    async () => {
      const started = await startStreamableHttpServer({
        host: '127.0.0.1',
        port: 0,
        mode: 'stateless',
        enableJsonResponse: true,
        version: '0.2.2-netem',
        shutdownDrainMs: 1_500,
        createServer: () => {
          const server = new Server(
            { name: 'netem-test', version: '0.2.2' },
            { capabilities: { tools: {} } },
          );
          server.setRequestHandler(ListToolsRequestSchema, async () => ({
            tools: [
              {
                name: 'ping',
                description: 'ping',
                inputSchema: { type: 'object', properties: {} },
              },
            ],
          }));
          return { server };
        },
      });

      try {
        setNetem('delay 15ms 8ms loss 8% reorder 20% 50%');

        await new Promise<void>((resolve) => {
          const sock = net.connect(started.port, '127.0.0.1', () => {
            sock.write(
              `POST /mcp HTTP/1.1\r\n` +
                `Host: 127.0.0.1:${started.port}\r\n` +
                `Content-Type: application/json\r\n` +
                `Accept: application/json, text/event-stream\r\n` +
                `Content-Length: 5000\r\n\r\n` +
                `{"jsonrpc":"2.0","id":1`,
            );
            setTimeout(() => {
              sock.resetAndDestroy();
              setTimeout(resolve, 100);
            }, 40);
          });
          sock.on('error', () => resolve());
        });

        const payloads = await Promise.all(
          Array.from({ length: 4 }, (_, i) =>
            fetch(started.url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: i + 1,
                method: 'tools/list',
                params: {},
              }),
              signal: AbortSignal.timeout(8_000),
            }).then(
              (r) => r.json() as Promise<{ result?: { tools?: unknown[] } }>,
            ),
          ),
        );
        for (const p of payloads) {
          assert.equal(p.result?.tools?.length, 1);
        }
      } finally {
        clearNetem();
        await started.close();
      }
    },
  );

  void it(
    'Streamable HTTP server bounds slowloris oversized Content-Length drain with 413 under netem rate limiting',
    { skip: !HAS_NETEM && 'Requires Linux netem inside unshare -rn' },
    async () => {
      const started = await startStreamableHttpServer({
        host: '127.0.0.1',
        port: 0,
        mode: 'stateless',
        enableJsonResponse: true,
        version: '0.2.2-netem',
        shutdownDrainMs: 1_000,
        webhookSecret: 'test-secret',
        onWebhookRequest: async () => ({ status: 200, body: { ok: true } }),
        createServer: () => {
          const server = new Server(
            { name: 'netem-test', version: '0.2.2' },
            { capabilities: { tools: {} } },
          );
          return { server };
        },
      });

      const sockets: net.Socket[] = [];
      try {
        setNetem('delay 20ms rate 32kbit');

        const responseText = await new Promise<string>((resolve) => {
          let buf = '';
          const sock = net.connect(started.port, '127.0.0.1', () => {
            sockets.push(sock);
            sock.write(
              `POST /webhooks/ado HTTP/1.1\r\n` +
                `Host: 127.0.0.1:${started.port}\r\n` +
                `Content-Type: application/json\r\n` +
                `Content-Length: 300000\r\n\r\n` +
                `{"a":1}`,
            );
          });
          sock.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8');
            if (buf.includes('413')) {
              resolve(buf);
            }
          });
          sock.on('close', () => resolve(buf));
          sock.on('error', () => resolve(buf));
          const timer = setTimeout(() => resolve(buf), 3_500);
          timer.unref();
        });

        assert.match(
          responseText,
          /HTTP\/1\.1 413/,
          `Expected 413 after bounded drain timeout, got: ${JSON.stringify(responseText)}`,
        );
      } finally {
        for (const s of sockets) {
          s.destroy();
        }
        clearNetem();
        await started.close();
      }
    },
  );

  void it(
    'HttpClient bounds overflowing Retry-After 429 headers and supports AbortSignal cancellation under netem',
    { skip: !HAS_NETEM && 'Requires Linux netem inside unshare -rn' },
    async () => {
      const srv = createServer((req, res) => {
        if (req.url?.includes('/429')) {
          res.writeHead(429, {
            'Content-Type': 'application/json',
            'Retry-After': '9999999999999',
          });
          res.end(JSON.stringify({ message: 'Too many requests' }));
          return;
        }
        const timer = setTimeout(() => {
          try {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } catch {
            // Aborted by caller signal
          }
        }, 1_500);
        timer.unref();
      });
      await new Promise<void>((resolveListen) => {
        srv.listen(0, '127.0.0.1', () => {
          resolveListen();
        });
      });
      const { port } = srv.address() as AddressInfo;

      try {
        setNetem('delay 30ms 10ms loss 3%');
        const client = createHttpClient({ defaultTimeoutMs: 5_000 });

        let caught: unknown;
        try {
          await client.get(`http://127.0.0.1:${port}/429`);
        } catch (err) {
          caught = err;
        }
        const mapped = mapHttpErrorToAzureDevOpsError(caught, 'polling test');
        assert.ok(mapped instanceof AzureDevOpsRateLimitError);
        assert.ok(Number.isFinite(mapped.resetAt.getTime()));
        assert.doesNotThrow(() => formatErrorForMcpResponse(mapped));

        const ac = new AbortController();
        setTimeout(() => ac.abort(), 120);
        const start = Date.now();
        await assert.rejects(() =>
          client.get(`http://127.0.0.1:${port}/slow`, { signal: ac.signal }),
        );
        assert.ok(Date.now() - start < 900);
      } finally {
        clearNetem();
        srv.closeAllConnections();
        await new Promise<void>((resolveClose) => {
          srv.close(() => {
            resolveClose();
          });
        });
      }
    },
  );
});
