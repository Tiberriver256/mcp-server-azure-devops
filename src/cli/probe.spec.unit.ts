import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { parseAzureDevOpsGitRemote, probeAzureDevOpsWithPat } from './probe.ts';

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
});
