import { AzureDevOpsValidationError } from '../shared/errors/azure-devops-errors.ts';
import { timingSafeTokenEqual } from '../shared/http/http-primitives.ts';

export { timingSafeTokenEqual };

export const MAX_MCP_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

/**
 * Local filesystem tools that MUST remain disabled by default under Streamable HTTP
 * transport to prevent arbitrary container/host file reads or writes over the network.
 */
export const HTTP_LOCKED_OUT_TOOLS = [
  'create_work_item_attachment',
  'get_work_item_attachment',
] as const;

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);
const DEFAULT_ALLOWED_ORIGINS = new Set([
  'http://localhost',
  'http://127.0.0.1',
  'http://::1',
  'https://localhost',
  'https://127.0.0.1',
  'https://::1',
]);

const IPV4_MAPPED_PREFIX = 0xffffn << 32n;

export interface HostAndOriginValidationOptions {
  allowedHosts?: readonly string[] | undefined;
  allowedOrigins?: readonly string[] | undefined;
}

export interface CompiledHostOriginPolicy {
  readonly allowedHosts: ReadonlySet<string>;
  readonly allowedOrigins: ReadonlySet<string>;
}

const DEFAULT_HOST_ORIGIN_POLICY: CompiledHostOriginPolicy = {
  allowedHosts: LOOPBACK_HOSTNAMES,
  allowedOrigins: DEFAULT_ALLOWED_ORIGINS,
};

export type HostAndOriginValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 403; readonly reason: string };

export interface HttpServerSecurityConfig {
  host: string;
  authToken?: string | undefined;
  allowUnauthenticated?: boolean | undefined;
}

export interface HttpHeaderBag {
  readonly host?: string | readonly string[] | undefined;
  readonly origin?: string | readonly string[] | undefined;
  readonly authorization?: string | readonly string[] | undefined;
  readonly 'x-api-key'?: string | readonly string[] | undefined;
  readonly 'x-forwarded-for'?: string | readonly string[] | undefined;
}

export interface ParsedIpAddress {
  readonly family: 4 | 6;
  readonly value: bigint;
}

interface CidrSubnet {
  readonly shift: bigint;
  readonly prefixValue: bigint;
}

interface Ipv4CidrSubnet {
  readonly mask: number;
  readonly network: number;
}

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

/**
 * Parses a Host header or hostname token (optionally with `:port`) into a
 * lowercase, bracket-stripped hostname. Rejects whitespace, credentials, paths,
 * queries, fragments, and malformed hosts.
 */
function parseHostnamePortAgnostic(rawHost: string): string | undefined {
  const trimmed = rawHost.trim();
  if (!trimmed || /[\s/@?#\\]/.test(trimmed)) {
    return undefined;
  }

  // Handle bare unbracketed IPv6 literals such as `::1` or `::`
  const colonCount = (trimmed.match(/:/g) ?? []).length;
  const candidateForUrl =
    !trimmed.startsWith('[') && colonCount > 1 ? `[${trimmed}]` : trimmed;

  try {
    const parsed = new URL(`http://${candidateForUrl}`);
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return undefined;
    }
    return stripIpv6Brackets(parsed.hostname.toLowerCase());
  } catch {
    return undefined;
  }
}

/**
 * Parses an Origin header into a port-agnostic `scheme://hostname` key.
 * Only `http:` and `https:` origins without credentials/path/query/fragment are accepted.
 */
function parseOriginPortAgnostic(rawOrigin: string): string | undefined {
  const trimmed = rawOrigin.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return undefined;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return undefined;
    }
    const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase());
    if (!hostname) {
      return undefined;
    }
    return `${parsed.protocol}//${hostname}`;
  } catch {
    return undefined;
  }
}

/**
 * Returns true if the provided host string resolves to a canonical loopback
 * address (`127.0.0.1`, `localhost`, `::1`, or `[::1]`, optionally with `:port`).
 * Rejects non-canonical integer, hex, octal, or shorthand IPv4 notations
 * (such as `2130706433`, `0x7f000001`, `127.1`, or `0177.0.0.1`).
 */
export function isLoopbackHost(host: string): boolean {
  const trimmed = host.trim().toLowerCase();
  const parsed = parseHostnamePortAgnostic(trimmed);
  if (parsed === undefined || !LOOPBACK_HOSTNAMES.has(parsed)) {
    return false;
  }
  const withoutPort = trimmed.startsWith('[')
    ? trimmed.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1')
    : (trimmed.match(/:/g)?.length ?? 0) === 1
      ? trimmed.slice(0, trimmed.indexOf(':'))
      : trimmed;
  return LOOPBACK_HOSTNAMES.has(withoutPort);
}

/**
 * Fail-closed startup guard: refuses non-loopback binds (e.g., `0.0.0.0` or `::`)
 * unless an authentication token is configured or `allowUnauthenticated: true`
 * is explicitly opted in.
 */
export function validateHttpServerSecurityConfig(
  options: HttpServerSecurityConfig,
): void {
  const hasAuthToken =
    typeof options.authToken === 'string' &&
    options.authToken.trim().length > 0;

  if (
    !isLoopbackHost(options.host) &&
    !hasAuthToken &&
    options.allowUnauthenticated !== true
  ) {
    throw new AzureDevOpsValidationError(
      `Refusing to bind Streamable HTTP server to non-loopback host "${options.host}" without authentication. Configure --http-auth-token (AZURE_DEVOPS_HTTP_AUTH_TOKEN) or explicitly opt in with --allow-unauthenticated.`,
    );
  }
}

function isCompiledHostOriginPolicy(
  value: HostAndOriginValidationOptions | CompiledHostOriginPolicy,
): value is CompiledHostOriginPolicy {
  return (
    value.allowedHosts !== undefined &&
    !Array.isArray(value.allowedHosts) &&
    value.allowedOrigins !== undefined &&
    !Array.isArray(value.allowedOrigins)
  );
}

/**
 * Precompiles `allowedHosts` and `allowedOrigins` allowlists into immutable
 * port-agnostic lookup sets (including loopback defaults) so per-request
 * validation runs in O(1) without re-allocating sets or re-parsing entries.
 * Malformed entries are silently ignored.
 */
export function compileHostOriginPolicy(
  options?: HostAndOriginValidationOptions,
): CompiledHostOriginPolicy {
  const hasCustomHosts =
    options?.allowedHosts !== undefined && options.allowedHosts.length > 0;
  const hasCustomOrigins =
    options?.allowedOrigins !== undefined && options.allowedOrigins.length > 0;

  if (!hasCustomHosts && !hasCustomOrigins) {
    return DEFAULT_HOST_ORIGIN_POLICY;
  }

  let allowedHosts: ReadonlySet<string> = LOOPBACK_HOSTNAMES;
  if (hasCustomHosts && options.allowedHosts) {
    const hosts = new Set<string>(LOOPBACK_HOSTNAMES);
    for (const entry of options.allowedHosts) {
      const normalized = parseHostnamePortAgnostic(entry);
      if (normalized) {
        hosts.add(normalized);
      }
    }
    allowedHosts = hosts;
  }

  let allowedOrigins: ReadonlySet<string> = DEFAULT_ALLOWED_ORIGINS;
  if (hasCustomOrigins && options.allowedOrigins) {
    const origins = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
    for (const entry of options.allowedOrigins) {
      const normalized = parseOriginPortAgnostic(entry);
      if (normalized) {
        origins.add(normalized);
      }
    }
    allowedOrigins = origins;
  }

  return { allowedHosts, allowedOrigins };
}

/**
 * Validates HTTP `Host` (port-agnostic against loopback + custom allowlist)
 * and `Origin` (when present, port-agnostic scheme+hostname check against
 * loopback + custom allowlist) to prevent DNS rebinding and cross-site attacks.
 */
export function validateHostAndOriginHeaders(
  headers: Pick<HttpHeaderBag, 'host' | 'origin'>,
  optionsOrPolicy:
    | HostAndOriginValidationOptions
    | CompiledHostOriginPolicy = DEFAULT_HOST_ORIGIN_POLICY,
): HostAndOriginValidationResult {
  const rawHost = headers.host;
  if (typeof rawHost !== 'string') {
    return {
      ok: false,
      status: 403,
      reason: 'Forbidden: Missing or invalid Host header',
    };
  }

  const parsedHost = parseHostnamePortAgnostic(rawHost);
  if (!parsedHost) {
    return {
      ok: false,
      status: 403,
      reason: 'Forbidden: Invalid Host header',
    };
  }

  const policy = isCompiledHostOriginPolicy(optionsOrPolicy)
    ? optionsOrPolicy
    : compileHostOriginPolicy(optionsOrPolicy);

  if (!policy.allowedHosts.has(parsedHost)) {
    return {
      ok: false,
      status: 403,
      reason: `Forbidden: Host "${parsedHost}" is not in the allowed hosts list`,
    };
  }

  const rawOrigin = headers.origin;
  if (rawOrigin !== undefined) {
    if (typeof rawOrigin !== 'string') {
      return {
        ok: false,
        status: 403,
        reason: 'Forbidden: Invalid Origin header',
      };
    }

    const parsedOrigin = parseOriginPortAgnostic(rawOrigin);
    if (!parsedOrigin) {
      return {
        ok: false,
        status: 403,
        reason: 'Forbidden: Invalid Origin header',
      };
    }

    if (!policy.allowedOrigins.has(parsedOrigin)) {
      return {
        ok: false,
        status: 403,
        reason: `Forbidden: Origin "${rawOrigin}" is not in the allowed origins list`,
      };
    }
  }

  return { ok: true };
}

/**
 * Verifies HTTP credential headers using constant-time comparison
 * against `Authorization: Bearer <token>` or `X-API-Key: <token>`.
 */
export function verifyHttpBearerAuthHeaders(
  headers: Pick<HttpHeaderBag, 'authorization' | 'x-api-key'>,
  authToken: string,
): boolean {
  if (!authToken) {
    return false;
  }

  const authorization = headers.authorization;
  if (authorization !== undefined) {
    if (typeof authorization !== 'string') {
      return false;
    }
    const trimmed = authorization.trim();
    if (trimmed.length <= 7 || trimmed.slice(0, 6).toLowerCase() !== 'bearer') {
      return false;
    }
    const sep = trimmed[6];
    if (sep !== ' ' && sep !== '\t') {
      return false;
    }
    const token = trimmed.slice(7).trim();
    if (token.length === 0) {
      return false;
    }
    return timingSafeTokenEqual(token, authToken);
  }

  const apiKey = headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.length > 0) {
    return timingSafeTokenEqual(apiKey.trim(), authToken);
  }

  return false;
}

/**
 * Zero-allocation dotted-quad IPv4 parser returning an unsigned 32-bit integer
 * (`0..0xffffffff`). Rejects leading zeros, empty octets, out-of-range octets,
 * and trailing characters.
 */
function parseIpv4Uint32(input: string): number | undefined {
  const len = input.length;
  if (len < 7 || len > 15) {
    return undefined;
  }
  let result = 0;
  let octetCount = 0;
  let i = 0;
  while (i < len) {
    if (octetCount === 4) {
      return undefined;
    }
    const start = i;
    let octet = 0;
    let digits = 0;
    while (i < len) {
      const code = input.charCodeAt(i);
      if (code === 46) {
        break;
      }
      if (code < 48 || code > 57) {
        return undefined;
      }
      if (digits === 1 && input.charCodeAt(start) === 48) {
        return undefined;
      }
      octet = octet * 10 + (code - 48);
      digits += 1;
      if (digits > 3 || octet > 255) {
        return undefined;
      }
      i += 1;
    }
    if (digits === 0) {
      return undefined;
    }
    result = ((result << 8) | octet) >>> 0;
    octetCount += 1;
    if (i < len) {
      // Must be a dot followed by another octet
      if (i === len - 1) {
        return undefined;
      }
      i += 1;
    }
  }
  return octetCount === 4 ? result : undefined;
}

function parseIpv4(input: string): bigint | undefined {
  const u32 = parseIpv4Uint32(input);
  return u32 === undefined ? undefined : BigInt(u32);
}

const IPV6_HEXTET_RE = /^[0-9a-fA-F]{1,4}$/;

function parseHextetSequence(
  part: string,
  allowTrailingIpv4: boolean,
): number[] | undefined {
  if (part === '') {
    return [];
  }
  const tokens = part.split(':');
  const groups: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || token.length === 0) {
      return undefined;
    }
    if (token.includes('.')) {
      if (!allowTrailingIpv4 || i !== tokens.length - 1) {
        return undefined;
      }
      const ipv4 = parseIpv4(token);
      if (ipv4 === undefined) {
        return undefined;
      }
      groups.push(Number((ipv4 >> 16n) & 0xffffn), Number(ipv4 & 0xffffn));
      continue;
    }
    if (!IPV6_HEXTET_RE.test(token)) {
      return undefined;
    }
    groups.push(Number.parseInt(token, 16));
  }
  return groups;
}

const IPV6_ZONE_ID_RE = /^[A-Za-z0-9._-]+$/;

function parseIpv6(input: string): bigint | undefined {
  let address = input;
  const zoneIdx = input.indexOf('%');
  if (zoneIdx !== -1) {
    const zoneId = input.slice(zoneIdx + 1);
    if (!IPV6_ZONE_ID_RE.test(zoneId)) {
      return undefined;
    }
    address = input.slice(0, zoneIdx);
  }
  if (!address.includes(':')) {
    return undefined;
  }
  const halves = address.split('::');
  if (halves.length > 2) {
    return undefined;
  }

  let groups: number[];
  const [firstHalf, secondHalf] = halves;
  if (firstHalf === undefined) {
    return undefined;
  }
  if (halves.length === 1) {
    const parsed = parseHextetSequence(firstHalf, true);
    if (!parsed || parsed.length !== 8) {
      return undefined;
    }
    groups = parsed;
  } else {
    if (secondHalf === undefined) {
      return undefined;
    }
    const left = parseHextetSequence(firstHalf, false);
    const right = parseHextetSequence(secondHalf, true);
    if (!left || !right || left.length + right.length > 7) {
      return undefined;
    }
    const zeroCount = 8 - left.length - right.length;
    groups = [...left, ...Array<number>(zeroCount).fill(0), ...right];
  }

  let result = 0n;
  for (const group of groups) {
    result = (result << 16n) | BigInt(group);
  }
  return result;
}

/**
 * Pure RFC-compliant IPv4 (dotted-quad without leading zeros) and IPv6
 * (including `::` compression, embedded IPv4, and optional RFC 6874 zone
 * identifiers) address parser.
 */
export function parseIpAddress(input: string): ParsedIpAddress | undefined {
  const v4 = parseIpv4(input);
  if (v4 !== undefined) {
    return { family: 4, value: v4 };
  }
  const v6 = parseIpv6(input);
  if (v6 !== undefined) {
    return { family: 6, value: v6 };
  }
  return undefined;
}

function toIpv6Space(parsed: ParsedIpAddress): bigint {
  return parsed.family === 4 ? IPV4_MAPPED_PREFIX + parsed.value : parsed.value;
}

const BRACKET_PORT_RE = /^:\d{1,5}$/;
const IPV4_PORT_RE = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/;

export function normalizeClientIp(raw: string): string {
  const trimmed = raw.trim();
  // Fast path for already-clean IPv4 addresses (digits and dots only)
  if (
    trimmed.length >= 7 &&
    trimmed.length <= 15 &&
    !trimmed.includes(':') &&
    !trimmed.includes('[')
  ) {
    let allV4Chars = true;
    for (let i = 0; i < trimmed.length; i += 1) {
      const c = trimmed.charCodeAt(i);
      if (c !== 46 && (c < 48 || c > 57)) {
        allV4Chars = false;
        break;
      }
    }
    if (allV4Chars) {
      return trimmed;
    }
  }
  let value = trimmed.toLowerCase();
  if (value.startsWith('[')) {
    const closeIdx = value.indexOf(']');
    if (closeIdx > 1) {
      const rest = value.slice(closeIdx + 1);
      if (rest === '' || BRACKET_PORT_RE.test(rest)) {
        value = value.slice(1, closeIdx);
      }
    }
  } else if (value.includes(':')) {
    // Strip optional `:port` on IPv4 addresses (for example `10.0.0.1:43210`
    // forwarded by Azure Application Gateway and similar reverse proxies).
    const ipv4PortMatch = IPV4_PORT_RE.exec(value);
    const ipv4Host = ipv4PortMatch?.[1];
    if (ipv4Host !== undefined && parseIpv4Uint32(ipv4Host) !== undefined) {
      value = ipv4Host;
    }
  }
  if (value.startsWith('::ffff:')) {
    const v4 = value.slice('::ffff:'.length);
    if (v4.includes('.')) {
      return v4;
    }
  }
  return value;
}

/**
 * Lookup matcher for operator-declared trusted reverse-proxy addresses and CIDRs.
 */
export interface TrustedProxyMatcher {
  readonly size: number;
  has(ip: string): boolean;
}

/**
 * Normalizes a list of operator-declared trusted reverse-proxy entries into a
 * lookup matcher (`::ffff:127.0.0.1` -> `127.0.0.1`, lowercase trimmed).
 * Entries may be exact addresses or CIDR ranges (e.g. `100.100.0.0/16`), since
 * managed ingress tiers such as Azure Container Apps forward from a pool of
 * internal addresses rather than one fixed IP.
 */
export function normalizeTrustedProxies(
  proxies?: readonly string[],
): TrustedProxyMatcher {
  const exact = new Set<string>();
  const ranges: CidrSubnet[] = [];
  const v4Ranges: Ipv4CidrSubnet[] = [];
  let anyV6CoversAllV4 = false;

  for (const raw of proxies ?? []) {
    const entry = raw.trim();
    const slash = entry.indexOf('/');
    if (slash >= 0) {
      // Keep the written address family: an IPv4-mapped IPv6 range such as
      // `::ffff:100.100.0.0/112` carries an IPv6 prefix, and checking in the
      // unified 128-bit IPv4-mapped space matches IPv4 peers natively.
      const network = entry
        .slice(0, slash)
        .trim()
        .toLowerCase()
        .replace(/^\[(.*)\]$/, '$1');
      const prefixText = entry.slice(slash + 1);
      const prefix = Number(prefixText);
      const parsed = parseIpAddress(network);
      if (
        !parsed ||
        !/^\d{1,3}$/.test(prefixText) ||
        prefix < 1 ||
        prefix > (parsed.family === 4 ? 32 : 128)
      ) {
        throw new AzureDevOpsValidationError(
          `Invalid trusted proxy CIDR "${entry}"`,
        );
      }
      const shift = BigInt((parsed.family === 4 ? 32 : 128) - prefix);
      const addr128 = toIpv6Space(parsed);
      const prefixValue = addr128 >> shift;
      ranges.push({ shift, prefixValue });

      if (parsed.family === 4) {
        const mask = prefix === 32 ? 0xffffffff : (~0 << (32 - prefix)) >>> 0;
        v4Ranges.push({
          mask,
          network: (Number(parsed.value) & mask) >>> 0,
        });
      } else if (prefix >= 96) {
        if (addr128 >> 32n === 0xffffn) {
          const v4Prefix = prefix - 96;
          if (v4Prefix === 0) {
            anyV6CoversAllV4 = true;
          } else {
            const mask =
              v4Prefix === 32 ? 0xffffffff : (~0 << (32 - v4Prefix)) >>> 0;
            v4Ranges.push({
              mask,
              network: (Number(addr128 & 0xffffffffn) & mask) >>> 0,
            });
          }
        }
      } else if (IPV4_MAPPED_PREFIX >> shift === prefixValue) {
        anyV6CoversAllV4 = true;
      }
      continue;
    }
    const normalized = normalizeClientIp(entry);
    if (normalized.length > 0) {
      exact.add(normalized);
    }
  }
  return {
    size: exact.size + ranges.length,
    has(ip: string): boolean {
      const normalized = normalizeClientIp(ip);
      if (exact.has(normalized)) {
        return true;
      }
      if (ranges.length === 0) {
        return false;
      }
      // Fast 32-bit path for IPv4 addresses (zero BigInt allocations)
      const v4 = parseIpv4Uint32(normalized);
      if (v4 !== undefined) {
        if (anyV6CoversAllV4) {
          return true;
        }
        for (const range of v4Ranges) {
          if ((v4 & range.mask) >>> 0 === range.network) {
            return true;
          }
        }
        return false;
      }
      const v6 = parseIpv6(normalized);
      if (v6 === undefined) {
        return false;
      }
      for (const range of ranges) {
        if (v6 >> range.shift === range.prefixValue) {
          return true;
        }
      }
      return false;
    },
  };
}

/**
 * Return true iff the immediate socket peer belongs to the operator-declared
 * trusted proxy allowlist.
 */
export function isTrustedProxyPeer(
  rawRemoteAddress: string | undefined,
  trustedProxies?: TrustedProxyMatcher,
): boolean {
  if (!rawRemoteAddress || !trustedProxies || trustedProxies.size === 0) {
    return false;
  }
  return trustedProxies.has(normalizeClientIp(rawRemoteAddress));
}

/**
 * Pure per-client rate-limit key resolver given raw peer IP and `X-Forwarded-For` header.
 */
export function resolveClientRateLimitKeyFromParts(
  rawRemoteAddress: string | undefined,
  xffHeader: string | readonly string[] | undefined,
  trustedProxies?: TrustedProxyMatcher,
): string {
  const remoteIp = rawRemoteAddress
    ? normalizeClientIp(rawRemoteAddress)
    : 'unknown';
  if (
    !trustedProxies ||
    trustedProxies.size === 0 ||
    !trustedProxies.has(remoteIp)
  ) {
    return remoteIp;
  }

  const xffRaw = Array.isArray(xffHeader) ? xffHeader.join(',') : xffHeader;
  if (typeof xffRaw !== 'string' || xffRaw.length === 0) {
    return remoteIp;
  }

  // Scan X-Forwarded-For from right to left to stop at the first untrusted hop
  // without allocating intermediate split/map/filter arrays.
  let end = xffRaw.length;
  let leftmostHop: string | undefined;
  while (end > 0) {
    const commaIdx = xffRaw.lastIndexOf(',', end - 1);
    const segment = xffRaw.slice(commaIdx + 1, end);
    const hop = normalizeClientIp(segment);
    if (hop.length > 0) {
      if (!trustedProxies.has(hop)) {
        return hop;
      }
      leftmostHop = hop;
    }
    end = commaIdx;
  }

  return leftmostHop ?? remoteIp;
}
