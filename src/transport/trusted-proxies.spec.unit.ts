import assert from 'node:assert/strict';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../shared/errors/index.ts';
import {
  normalizeTrustedProxies,
  resolveClientRateLimitKey,
} from './http-security.ts';

function request(remoteAddress: string, xff?: string): IncomingMessage {
  const socket = new Socket();
  Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
  const req = new IncomingMessage(socket);
  if (xff !== undefined) {
    req.headers['x-forwarded-for'] = xff;
  }
  return req;
}

void describe('trusted proxies', () => {
  void it('matches exact addresses and CIDR ranges, IPv4 and IPv6', () => {
    const trusted = normalizeTrustedProxies([
      '10.0.0.5',
      '100.100.0.0/16',
      'fd00::/8',
    ]);
    assert.equal(trusted.size, 3);
    assert.equal(trusted.has('10.0.0.5'), true);
    assert.equal(trusted.has('10.0.0.6'), false);
    assert.equal(trusted.has('100.100.42.7'), true);
    assert.equal(trusted.has('100.101.0.1'), false);
    assert.equal(trusted.has('fd12::1'), true);
    assert.equal(trusted.has('not-an-ip'), false);
  });

  void it('rejects malformed CIDR entries at startup', () => {
    for (const bad of [
      '100.100.0.0/33',
      '0.0.0.0/0',
      'nope/16',
      '10.0.0.0/',
      '::/0',
      '::/129',
      '/16',
      ' /8',
    ]) {
      assert.throws(
        () => normalizeTrustedProxies([bad]),
        AzureDevOpsValidationError,
        bad,
      );
    }
  });

  void it('normalizes the address passed to has() before matching', () => {
    const trusted = normalizeTrustedProxies(['10.0.0.5', 'fd00::1']);
    assert.equal(trusted.has('::ffff:10.0.0.5'), true);
    assert.equal(trusted.has('FD00::1'), true);
    assert.equal(trusted.has(' 10.0.0.5 '), true);
  });

  void it('accepts IPv4-mapped IPv6 ranges and matches the IPv4 peers they cover', () => {
    const trusted = normalizeTrustedProxies(['::ffff:100.100.0.0/112']);
    assert.equal(trusted.has('100.100.1.1'), true);
    assert.equal(trusted.has('100.101.0.1'), false);
  });

  void it('keys callers behind a trusted ingress range by their real address', () => {
    const trusted = normalizeTrustedProxies(['100.100.0.0/16']);
    // Two users arriving through different ingress replicas get separate keys.
    assert.equal(
      resolveClientRateLimitKey(request('100.100.3.4', '203.0.113.9'), trusted),
      '203.0.113.9',
    );
    assert.equal(
      resolveClientRateLimitKey(
        request('100.100.9.9', '198.51.100.7'),
        trusted,
      ),
      '198.51.100.7',
    );
  });

  void it('ignores addresses a client prepends to X-Forwarded-For', () => {
    const trusted = normalizeTrustedProxies(['100.100.0.0/16']);
    assert.equal(
      resolveClientRateLimitKey(
        request('100.100.3.4', '1.2.3.4, 203.0.113.9'),
        trusted,
      ),
      '203.0.113.9',
    );
  });

  void it('ignores X-Forwarded-For from a peer outside the trusted ranges', () => {
    const trusted = normalizeTrustedProxies(['100.100.0.0/16']);
    assert.equal(
      resolveClientRateLimitKey(request('203.0.113.50', '1.2.3.4'), trusted),
      '203.0.113.50',
    );
  });
});
