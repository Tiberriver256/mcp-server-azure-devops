import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseFileRootUri,
  parseFileRootUris,
  selectMatchingWorkspaceHint,
} from './workspace-roots.ts';

void describe('workspace-roots unit tests', () => {
  void it('parses POSIX, Windows drive, localhost, and percent-encoded file:// URIs', () => {
    assert.strictEqual(
      parseFileRootUri('file:///home/user/repo'),
      '/home/user/repo',
    );
    assert.strictEqual(
      parseFileRootUri('file:///home/user/my%20repo/'),
      '/home/user/my repo',
    );
    assert.strictEqual(parseFileRootUri('file:///'), '/');
    assert.strictEqual(
      parseFileRootUri('file://localhost/var/work/app'),
      '/var/work/app',
    );
    assert.strictEqual(parseFileRootUri('file:///C:/repo'), 'C:/repo');
    assert.strictEqual(parseFileRootUri('file:///C:/repo/'), 'C:/repo');
    assert.strictEqual(parseFileRootUri('file:///C:/'), 'C:/');
    assert.strictEqual(parseFileRootUri('file:///C:'), 'C:/');
    assert.strictEqual(
      parseFileRootUri('file:///c%3A/Users/My%20Name/repo'),
      'c:/Users/My Name/repo',
    );
    assert.strictEqual(
      parseFileRootUri('file://localhost/D:/Projects/App'),
      'D:/Projects/App',
    );
  });

  void it('rejects non-file schemes, UNC/remote hosts, queries, fragments, invalid encoding, encoded separators, and control bytes', () => {
    const rejected = [
      '',
      '   ',
      'not-a-uri',
      'https://dev.azure.com/contoso',
      'ado://contoso/Core/repo',
      'file://fileserver/share/repo',
      'file://10.0.0.5/share/repo',
      'file:////fileserver/share/repo',
      'file:///tmp/repo?foo=bar',
      'file:///tmp/repo#section',
      'file:///tmp/bad%2Fsep',
      'file:///tmp/bad%5Csep',
      'file:///tmp/bad%ZZenc',
      'file:///tmp/a\u0000b',
      'file:///tmp/a\nb',
      'file:///tmp/a\u007fb',
      'file:///tmp/a\u0085b',
      'file:///tmp/a%00b',
      'file:///tmp/a%0Ab',
      'file:///tmp/a%7Fb',
    ];
    for (const uri of rejected) {
      assert.strictEqual(
        parseFileRootUri(uri),
        undefined,
        `Expected rejection for ${JSON.stringify(uri)}`,
      );
    }
  });

  void it('deduplicates parsed root paths in client order', () => {
    const paths = parseFileRootUris([
      { uri: 'https://example.com/ignored' },
      { uri: 'file:///home/user/repo-a/', name: 'A' },
      { uri: 'file:///home/user/repo-a', name: 'A duplicate' },
      { uri: 'file:///C:/work/repo-b', name: 'B' },
    ]);
    assert.deepStrictEqual(paths, ['/home/user/repo-a', 'C:/work/repo-b']);
  });

  void it('selects the first matching workspace hint for Cloud Services and on-premises Server org URLs', () => {
    const cloudHint = selectMatchingWorkspaceHint(
      'https://dev.azure.com/Contoso/',
      [
        {
          path: '/tmp/other',
          orgUrl: 'https://dev.azure.com/fabrikam',
          project: 'OtherProj',
          isCloud: true,
        },
        {
          path: '/tmp/no-project',
          orgUrl: 'https://dev.azure.com/contoso',
          isCloud: true,
        },
        {
          path: '/tmp/match',
          orgUrl: 'https://contoso.visualstudio.com',
          project: 'Payments',
          repository: 'billing-api',
          isCloud: true,
        },
      ],
    );
    assert.deepStrictEqual(cloudHint, {
      path: '/tmp/match',
      orgUrl: 'https://contoso.visualstudio.com',
      project: 'Payments',
      repository: 'billing-api',
    });

    const onPremHint = selectMatchingWorkspaceHint(
      'https://ado.corp:8080/tfs/DefaultCollection',
      [
        {
          path: '/tmp/invalid-remote',
          orgUrl: 'not a valid url',
          project: 'Ignored',
          isCloud: false,
        },
        {
          path: '/tmp/server-match',
          orgUrl: 'https://ado.corp:8080/tfs/DefaultCollection/',
          project: 'Backend',
          isCloud: false,
        },
      ],
    );
    assert.deepStrictEqual(onPremHint, {
      path: '/tmp/server-match',
      orgUrl: 'https://ado.corp:8080/tfs/DefaultCollection/',
      project: 'Backend',
    });

    assert.strictEqual(selectMatchingWorkspaceHint('   ', []), undefined);
    assert.strictEqual(
      selectMatchingWorkspaceHint('not-a-url', [
        {
          path: '/tmp/a',
          orgUrl: 'https://dev.azure.com/contoso',
          project: 'Core',
          isCloud: true,
        },
      ]),
      undefined,
    );
    assert.strictEqual(
      selectMatchingWorkspaceHint('https://dev.azure.com/contoso', []),
      undefined,
    );
  });
});
