import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  isAzureDevOpsServicesUrl,
  resolveAzureDevOpsBaseUrls,
} from '../shared/azure-devops-url.ts';

const execFileAsync = promisify(execFile);

export interface DetectedGitRemote {
  readonly orgUrl: string;
  readonly project?: string | undefined;
  readonly isCloud: boolean;
}

/**
 * Parse an Azure DevOps Git remote URL (HTTPS or SSH, Cloud Services or
 * on-premises Server with or without `/tfs`) into a clean organization or
 * collection URL with any embedded userinfo credentials stripped.
 */
export function parseAzureDevOpsGitRemote(
  rawRemote: string,
): DetectedGitRemote | undefined {
  const trimmed = rawRemote.trim();
  if (!trimmed) {
    return undefined;
  }

  // Cloud SSH: git@ssh.dev.azure.com:v3/{org}/{project}/{repo}
  const cloudSsh =
    /^(?:git@)?ssh\.dev\.azure\.com:v3\/([^/]+)\/([^/]+)\/[^/]+$/i.exec(
      trimmed,
    );
  if (cloudSsh && cloudSsh[1] !== undefined && cloudSsh[2] !== undefined) {
    return {
      orgUrl: `https://dev.azure.com/${cloudSsh[1]}`,
      project: decodeSafe(cloudSsh[2]),
      isCloud: true,
    };
  }

  // Legacy Cloud SSH: {org}@vs-ssh.visualstudio.com:v3/{org}/{project}/{repo}
  const legacySsh =
    /^[^@]+@vs-ssh\.visualstudio\.com:v3\/([^/]+)\/([^/]+)\/[^/]+$/i.exec(
      trimmed,
    );
  if (legacySsh && legacySsh[1] !== undefined && legacySsh[2] !== undefined) {
    return {
      orgUrl: `https://dev.azure.com/${legacySsh[1]}`,
      project: decodeSafe(legacySsh[2]),
      isCloud: true,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (
    parsed.protocol !== 'https:' &&
    parsed.protocol !== 'http:' &&
    parsed.protocol !== 'ssh:'
  ) {
    return undefined;
  }

  // Always strip embedded credentials (`user:pass@host`)
  const protocol = parsed.protocol === 'http:' ? 'http:' : 'https:';
  const host = parsed.hostname.toLowerCase();
  const portSuffix =
    parsed.port &&
    parsed.protocol !== 'ssh:' &&
    !(
      (protocol === 'https:' && parsed.port === '443') ||
      (protocol === 'http:' && parsed.port === '80')
    )
      ? `:${parsed.port}`
      : '';
  const origin = `${protocol}//${parsed.hostname}${portSuffix}`;

  const segments = parsed.pathname
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  // Cloud dev.azure.com/{org}/{project}/_git/{repo}
  if (host === 'dev.azure.com') {
    const org = segments[0];
    if (org === undefined) {
      return undefined;
    }
    const gitIdx = segments.findIndex((s) => s.toLowerCase() === '_git');
    const projectSeg = segments[1];
    const project =
      gitIdx >= 2 && projectSeg !== undefined
        ? decodeSafe(projectSeg)
        : undefined;
    return {
      orgUrl: `https://dev.azure.com/${org}`,
      project,
      isCloud: true,
    };
  }

  // Legacy {org}.visualstudio.com/{project}/_git/{repo}
  if (host.endsWith('.visualstudio.com')) {
    const org = host.slice(0, -'.visualstudio.com'.length);
    if (!org || org.includes('.')) {
      return undefined;
    }
    const gitIdx = segments.findIndex((s) => s.toLowerCase() === '_git');
    const firstSeg = segments[0];
    const secondSeg = segments[1];
    const project =
      gitIdx >= 1 &&
      firstSeg !== undefined &&
      firstSeg.toLowerCase() !== 'defaultcollection'
        ? decodeSafe(firstSeg)
        : gitIdx >= 2 && secondSeg !== undefined
          ? decodeSafe(secondSeg)
          : undefined;
    return {
      orgUrl: `https://dev.azure.com/${org}`,
      project,
      isCloud: true,
    };
  }

  // On-premises Azure DevOps Server: must contain `/_git/`
  const gitIdx = segments.findIndex((s) => s.toLowerCase() === '_git');
  if (gitIdx < 2) {
    return undefined;
  }
  const projectSeg = segments[gitIdx - 1];
  if (projectSeg === undefined) {
    return undefined;
  }
  const project = decodeSafe(projectSeg);
  const collectionSegments = segments.slice(0, gitIdx - 1);
  if (collectionSegments.length === 0) {
    return undefined;
  }
  const orgUrl = `${origin}/${collectionSegments.join('/')}`;
  return {
    orgUrl,
    project,
    isCloud: isAzureDevOpsServicesUrl(orgUrl),
  };
}

function decodeSafe(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Inspect `git remote get-url origin` in the current working directory.
 * Returns `undefined` cleanly when not inside a git repo or when origin is not Azure DevOps.
 */
export function detectAzureDevOpsFromGitCwd(
  cwd: string = process.cwd(),
): DetectedGitRemote | undefined {
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3_000,
    }).trim();
    return parseAzureDevOpsGitRemote(remote);
  } catch {
    return undefined;
  }
}

/**
 * Asynchronously inspect `git remote get-url origin` in the given working directory.
 * Returns `undefined` cleanly when not inside a git repo, on timeout, or when origin is not Azure DevOps.
 */
export async function detectAzureDevOpsFromGitCwdAsync(
  cwd: string = process.cwd(),
): Promise<DetectedGitRemote | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['remote', 'get-url', 'origin'],
      {
        cwd,
        encoding: 'utf8',
        timeout: 3_000,
        windowsHide: true,
      },
    );
    return parseAzureDevOpsGitRemote(stdout.trim());
  } catch {
    return undefined;
  }
}

/**
 * Probe whether Azure CLI (`az`) currently has an active signed-in session.
 */
export function probeAzureCliLogin(): {
  readonly loggedIn: boolean;
  readonly accountName?: string;
} {
  try {
    const raw = execFileSync(
      'az',
      ['account', 'show', '--query', 'user.name', '-o', 'tsv'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5_000,
      },
    ).trim();
    return raw.length > 0
      ? { loggedIn: true, accountName: raw }
      : { loggedIn: false };
  } catch {
    return { loggedIn: false };
  }
}

export interface ProbeProjectItem {
  readonly id: string;
  readonly name: string;
}

export type ConnectionProbeResult =
  | {
      readonly ok: true;
      readonly apiVersion: string;
      readonly serverLabel: string;
      readonly projects: readonly ProbeProjectItem[];
    }
  | {
      readonly ok: false;
      readonly status?: number;
      readonly reason: string;
      readonly hint: string;
    };

export interface ConnectionProbeInput {
  readonly orgUrl: string;
  readonly pat: string;
  readonly preferredApiVersion?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

function labelForApiVersion(version: string, isCloud: boolean): string {
  if (isCloud) {
    return 'Azure DevOps Services';
  }
  switch (version) {
    case '7.0':
      return 'Azure DevOps Server 2022';
    case '6.0':
      return 'Azure DevOps Server 2020';
    case '5.0':
      return 'Azure DevOps Server 2019';
    default:
      return `Azure DevOps Server (API ${version})`;
  }
}

const MAX_PROBE_RESPONSE_BYTES = 2 * 1024 * 1024;

async function readBoundedProbeText(res: Response): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_PROBE_RESPONSE_BYTES) {
      throw new Error(
        `Response exceeded maximum probe size of ${MAX_PROBE_RESPONSE_BYTES} bytes`,
      );
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      if (value) {
        total += value.byteLength;
        if (total > MAX_PROBE_RESPONSE_BYTES) {
          finished = true;
          await reader.cancel().catch(() => undefined);
          throw new Error(
            `Response exceeded maximum probe size of ${MAX_PROBE_RESPONSE_BYTES} bytes`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    if (!finished) {
      void reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function buildProbeNetworkFailure(
  coreBaseUrl: string,
  err: unknown,
): ConnectionProbeResult {
  const msg = err instanceof Error ? err.message : String(err);
  const cleanMsg = msg.endsWith('.') ? msg : `${msg}.`;
  const isTls = /cert|tls|ssl|self-signed|unable to verify/i.test(msg);
  return {
    ok: false,
    reason: `Network error contacting ${coreBaseUrl}: ${cleanMsg}`,
    hint: isTls
      ? 'If your server uses an internal corporate CA, export NODE_EXTRA_CA_CERTS=/path/to/ca-bundle.pem.'
      : 'Check your URL, VPN connection, and firewall access to the Azure DevOps host.',
  };
}

/**
 * Probe `_apis/projects` live with PAT Basic authentication to verify reachability,
 * credentials, TLS trust, and highest supported GA REST `api-version`
 * (`7.1` on Cloud; `7.0` -> `6.0` -> `5.0` on Azure DevOps Server).
 */
export async function probeAzureDevOpsWithPat(
  input: ConnectionProbeInput,
): Promise<ConnectionProbeResult> {
  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = input.timeoutMs ?? 10_000;
  const base = resolveAzureDevOpsBaseUrls(input.orgUrl);
  const isCloud = base.type === 'services';

  const versions = input.preferredApiVersion
    ? [input.preferredApiVersion]
    : isCloud
      ? ['7.1']
      : ['7.0', '6.0', '5.0'];

  const authHeader = `Basic ${Buffer.from(`:${input.pat}`, 'utf8').toString('base64')}`;
  let lastError: ConnectionProbeResult | undefined;

  for (const version of versions) {
    const url = `${base.coreBaseUrl}/_apis/projects?api-version=${encodeURIComponent(version)}&$top=10`;
    let res: Response;
    try {
      res = await fetchFn(url, {
        method: 'GET',
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return buildProbeNetworkFailure(base.coreBaseUrl, err);
    }

    if (res.status === 203 || res.status === 401) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: res.status,
        reason: `Authentication rejected with HTTP ${res.status}.`,
        hint: 'Check that your PAT is active, not expired, and belongs to this organization or collection.',
      };
    }

    if (res.status === 403) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: 403,
        reason: 'Permission denied with HTTP 403.',
        hint: 'Ensure your PAT includes the Project and Team (Read) scope.',
      };
    }

    if (res.status === 400) {
      const bodyText = await readBoundedProbeText(res).catch(() => '');
      if (/VssVersionOutOfRangeException|api-version/i.test(bodyText)) {
        lastError = {
          ok: false,
          status: 400,
          reason: `Server rejected api-version=${version} (HTTP 400 VssVersionOutOfRangeException).`,
          hint: 'Use a lower AZURE_DEVOPS_API_VERSION (7.0 for Server 2022, 6.0 for 2020, or 5.0 for 2019).',
        };
        continue;
      }
      return {
        ok: false,
        status: 400,
        reason: `Server returned HTTP 400 for ${url}.`,
        hint: 'Verify the organization or collection URL path (for example /tfs/DefaultCollection).',
      };
    }

    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: 404,
        reason: `Endpoint not found (HTTP 404) at ${base.coreBaseUrl}.`,
        hint: 'Check your organization name or Azure DevOps Server collection path (with or without /tfs).',
      };
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: res.status,
        reason: `Unexpected HTTP ${res.status} from ${base.coreBaseUrl}.`,
        hint: 'Inspect server health and retry with AZURE_DEVOPS_LOG_LEVEL=debug.',
      };
    }

    let rawText: string;
    try {
      rawText = await readBoundedProbeText(res);
    } catch (err) {
      return buildProbeNetworkFailure(base.coreBaseUrl, err);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        status: res.status,
        reason: 'Server returned non-JSON content (often a sign-in redirect).',
        hint: 'Verify the PAT and ensure the URL points directly to your Azure DevOps collection.',
      };
    }

    const rawValue: unknown =
      typeof payload === 'object' && payload !== null && 'value' in payload
        ? payload.value
        : undefined;
    const rawItems: unknown[] = Array.isArray(rawValue) ? rawValue : [];
    const projects: ProbeProjectItem[] = rawItems
      .filter(
        (item): item is { id: string; name: string } =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as { id?: unknown }).id === 'string' &&
          typeof (item as { name?: unknown }).name === 'string',
      )
      .map((item) => ({ id: item.id, name: item.name }));

    return {
      ok: true,
      apiVersion: version,
      serverLabel: labelForApiVersion(version, isCloud),
      projects,
    };
  }

  return (
    lastError ?? {
      ok: false,
      reason: 'Could not negotiate a supported REST api-version.',
      hint: 'Set AZURE_DEVOPS_API_VERSION explicitly in ado-mcp.env.',
    }
  );
}
