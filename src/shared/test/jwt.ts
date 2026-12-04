import { sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

function encode(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** Sign a compact RS256 JWT for tests (undefined claims are dropped). */
export function signJwt(
  privateKey: KeyObject,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  const signingInput = `${encode(header)}.${encode(payload)}`;
  const signature = sign(
    'RSA-SHA256',
    Buffer.from(signingInput, 'utf8'),
    privateKey,
  ).toString('base64url');
  return `${signingInput}.${signature}`;
}
