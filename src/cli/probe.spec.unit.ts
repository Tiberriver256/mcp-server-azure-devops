import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import {
  detectAzureDevOpsFromGitCwd,
  detectAzureDevOpsFromGitCwdAsync,
  parseAzureDevOpsGitRemote,
  probeAzureDevOpsWithPat,
} from './probe.ts';

async function withMockServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

void describe('probe', () => {
  void it('parses Cloud HTTPS/SSH, legacy visualstudio.com, and Server /tfs & non-/tfs remotes while stripping credentials', () => {
    assert.deepEqual(
      parseAzureDevOpsGitRemote(
        'https://user:supersecret@dev.azure.com/contoso/My%20Project/_git/web-app',
      ),
      {
        orgUrl: 'https://dev.azure.com/contoso',
        project: 'My Project',
        isCloud: true,
      },
    );

    assert.deepEqual(
      parseAzureDevOpsGitRemote(
        'git@ssh.dev.azure.com:v3/contoso/Core/api-service',
      ),
      {
        orgUrl: 'https://dev.azure.com/contoso',
        project: 'Core',
        isCloud: true,
      },
    );

    assert.deepEqual(
      parseAzureDevOpsGitRemote(
        'https://contoso.visualstudio.com/DefaultCollection/Portal/_git/ui',
      ),
      {
        orgUrl: 'https://dev.azure.com/contoso',
        project: 'Portal',
        isCloud: true,
      },
    );

    assert.deepEqual(
      parseAzureDevOpsGitRemote(
        'https://alice:pw@ado.corp:8080/tfs/DefaultCollection/Backend/_git/orders',
      ),
      {
        orgUrl: 'https://ado.corp:8080/tfs/DefaultCollection',
        project: 'Backend',
        isCloud: false,
      },
    );

    assert.deepEqual(
      parseAzureDevOpsGitRemote(
        'https://ado.corp/DefaultCollection/Backend/_git/orders',
      ),
      {
        orgUrl: 'https://ado.corp/DefaultCollection',
        project: 'Backend',
        isCloud: false,
      },
    );

    assert.equal(
      parseAzureDevOpsGitRemote('https://github.com/org/repo.git'),
      undefined,
    );
  });

  void it('probes live Azure DevOps Server 2020 by falling back from 7.0 VssVersionOutOfRangeException to 6.0', async () => {
    const requestedVersions: string[] = [];
    await withMockServer(
      (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const ver = url.searchParams.get('api-version') ?? '';
        requestedVersions.push(ver);

        assert.equal(
          req.headers.authorization,
          `Basic ${Buffer.from(':my-test-pat', 'utf8').toString('base64')}`,
        );

        if (ver === '7.0') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              typeKey: 'VssVersionOutOfRangeException',
              message: 'Requested api-version 7.0 is not supported',
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            value: [
              { id: '1', name: 'Core' },
              { id: '2', name: 'Billing' },
            ],
          }),
        );
      },
      async (baseUrl) => {
        const result = await probeAzureDevOpsWithPat({
          orgUrl: `${baseUrl}/tfs/DefaultCollection`,
          pat: 'my-test-pat',
        });
        assert.equal(result.ok, true);
        if (result.ok) {
          assert.equal(result.apiVersion, '6.0');
          assert.equal(result.serverLabel, 'Azure DevOps Server 2020');
          assert.deepEqual(result.projects, [
            { id: '1', name: 'Core' },
            { id: '2', name: 'Billing' },
          ]);
        }
        assert.deepEqual(requestedVersions, ['7.0', '6.0']);
      },
    );
  });

  void it('returns actionable hints for 401, 203, 403, 404, non-JSON, and TLS errors', async () => {
    await withMockServer(
      (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname.startsWith('/auth401')) {
          res.writeHead(401);
          res.end();
        } else if (url.pathname.startsWith('/auth203')) {
          res.writeHead(203, { 'Content-Type': 'text/html' });
          res.end('<html>Sign in</html>');
        } else if (url.pathname.startsWith('/perm403')) {
          res.writeHead(403);
          res.end();
        } else if (url.pathname.startsWith('/html200')) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html>Login</html>');
        } else {
          res.writeHead(404);
          res.end();
        }
      },
      async (baseUrl) => {
        const r401 = await probeAzureDevOpsWithPat({
          orgUrl: `${baseUrl}/auth401`,
          pat: 'x',
        });
        assert.equal(r401.ok, false);
        if (!r401.ok) {
          assert.equal(r401.status, 401);
          assert.match(r401.hint, /PAT/);
        }

        const r203 = await probeAzureDevOpsWithPat({
          orgUrl: `${baseUrl}/auth203`,
          pat: 'x',
        });
        assert.equal(r203.ok, false);
        if (!r203.ok) {
          assert.equal(r203.status, 203);
        }

        const r403 = await probeAzureDevOpsWithPat({
          orgUrl: `${baseUrl}/perm403`,
          pat: 'x',
        });
        assert.equal(r403.ok, false);
        if (!r403.ok) {
          assert.equal(r403.status, 403);
          assert.match(r403.hint, /Project and Team/);
        }

        const rHtml = await probeAzureDevOpsWithPat({
          orgUrl: `${baseUrl}/html200`,
          pat: 'x',
        });
        assert.equal(rHtml.ok, false);
        if (!rHtml.ok) {
          assert.match(rHtml.reason, /non-JSON/);
        }

        const r404 = await probeAzureDevOpsWithPat({
          orgUrl: `${baseUrl}/missing`,
          pat: 'x',
        });
        assert.equal(r404.ok, false);
        if (!r404.ok) {
          assert.equal(r404.status, 404);
        }
      },
    );

    const tlsResult = await probeAzureDevOpsWithPat({
      orgUrl: 'https://ado.internal/tfs/DefaultCollection',
      pat: 'x',
      fetchImpl: () =>
        Promise.reject(new Error('unable to verify the first certificate')),
    });
    assert.equal(tlsResult.ok, false);
    if (!tlsResult.ok) {
      assert.match(tlsResult.hint, /NODE_EXTRA_CA_CERTS/);
    }
  });

  void it('detectAzureDevOpsFromGitCwdAsync resolves remotes from real git repos and subdirectories and returns undefined for non-git or missing paths', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-probe-async-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const repoDir = path.join(tmpDir, 'repo');
    const subDir = path.join(repoDir, 'nested', 'pkg');
    const nonGitDir = path.join(tmpDir, 'not-a-repo');
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(nonGitDir, { recursive: true });

    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync(
      'git',
      [
        'remote',
        'add',
        'origin',
        'https://dev.azure.com/contoso/AsyncProj/_git/demo',
      ],
      { cwd: repoDir, stdio: 'ignore' },
    );

    assert.deepEqual(await detectAzureDevOpsFromGitCwdAsync(repoDir), {
      orgUrl: 'https://dev.azure.com/contoso',
      project: 'AsyncProj',
      isCloud: true,
    });
    assert.deepEqual(await detectAzureDevOpsFromGitCwdAsync(subDir), {
      orgUrl: 'https://dev.azure.com/contoso',
      project: 'AsyncProj',
      isCloud: true,
    });
    assert.equal(await detectAzureDevOpsFromGitCwdAsync(nonGitDir), undefined);
    assert.equal(
      await detectAzureDevOpsFromGitCwdAsync(
        path.join(tmpDir, 'does-not-exist'),
      ),
      undefined,
    );
  });

  void it('detectAzureDevOpsFromGitCwdAsync keeps event-loop timers firing during slow git probes unlike sync detectAzureDevOpsFromGitCwd', async (t) => {
    if (process.platform === 'win32') {
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-probe-slow-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir);
    const fakeGitPath = path.join(binDir, 'git');
    fs.writeFileSync(
      fakeGitPath,
      "#!/bin/sh\nsleep 0.25\nprintf '%s\\n' 'https://dev.azure.com/contoso/SlowProj/_git/repo'\n",
      { mode: 0o755 },
    );

    const prevPath = process.env['PATH'] ?? '';
    process.env['PATH'] = `${binDir}${path.delimiter}${prevPath}`;
    try {
      // Measure sync blocking baseline: timers cannot fire until execFileSync returns
      let syncTicks = 0;
      const syncStart = performance.now();
      const syncTimer = setInterval(() => {
        syncTicks += 1;
      }, 15);
      const syncResult = detectAzureDevOpsFromGitCwd(tmpDir);
      const syncElapsedMs = performance.now() - syncStart;
      clearInterval(syncTimer);

      assert.deepEqual(syncResult, {
        orgUrl: 'https://dev.azure.com/contoso',
        project: 'SlowProj',
        isCloud: true,
      });
      assert.equal(syncTicks, 0);
      assert.ok(
        syncElapsedMs >= 180,
        `Expected sync probe to block for >=180ms, got ${syncElapsedMs}ms`,
      );

      // Measure async non-blocking behavior: timers keep firing on schedule while git runs
      let asyncTicks = 0;
      let asyncMaxGapMs = 0;
      let lastTickAt = performance.now();
      const asyncTimer = setInterval(() => {
        const now = performance.now();
        asyncMaxGapMs = Math.max(asyncMaxGapMs, now - lastTickAt);
        lastTickAt = now;
        asyncTicks += 1;
      }, 15);
      const asyncResult = await detectAzureDevOpsFromGitCwdAsync(tmpDir);
      clearInterval(asyncTimer);

      assert.deepEqual(asyncResult, {
        orgUrl: 'https://dev.azure.com/contoso',
        project: 'SlowProj',
        isCloud: true,
      });
      assert.ok(
        asyncTicks >= 5,
        `Expected >=5 timer ticks during async probe, got ${asyncTicks}`,
      );
      assert.ok(
        asyncMaxGapMs < syncElapsedMs / 2,
        `Expected async max timer gap (${asyncMaxGapMs}ms) to be well below sync block (${syncElapsedMs}ms)`,
      );
    } finally {
      process.env['PATH'] = prevPath;
    }
  });
});
