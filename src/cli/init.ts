import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import {
  formatOrgUrlForLog,
  resolveAzureDevOpsBaseUrls,
} from '../shared/azure-devops-url.ts';
import {
  parseBooleanOption,
  parseCsvList,
  resolveSelectedToolsets,
} from '../shared/config/tool-filter.ts';
import type { ToolsetName } from '../shared/config/tool-filter.ts';
import { VERSION } from '../shared/config/version.ts';
import {
  AzureDevOpsValidationError,
  redactSecrets,
} from '../shared/errors/index.ts';
import {
  TARGET_CLIENTS,
  getDefaultPathContext,
  mergeClientMcpConfig,
  quotePosixShellArg,
  renderClaudeCodeCommand,
  renderDockerRunCommand,
  resolveClientConfigPath,
  resolveDefaultEnvFilePath,
  writeFileAtomically,
} from './client-config.ts';
import type { ClientPathContext, TargetClient } from './client-config.ts';
import { renderSelfDocumentingEnvFile } from './env-template.ts';
import type { EnvTemplateValues } from './env-template.ts';
import { formatPatScopeGuidance, isPlaceholderValue } from './pat-scopes.ts';
import {
  detectAzureDevOpsFromGitCwd,
  probeAzureCliLogin,
  probeAzureDevOpsWithPat,
} from './probe.ts';
import type {
  ConnectionProbeInput,
  ConnectionProbeResult,
  DetectedGitRemote,
  ProbeProjectItem,
} from './probe.ts';
import {
  LineStreamReader,
  confirmPrompt,
  createProcessTerminalIO,
  paint,
  passwordPrompt,
  selectPrompt,
  textPrompt,
  writeErrorLine,
  writeLine,
} from './prompts.ts';
import type { SelectChoice, TerminalIO } from './prompts.ts';

export type InitAuthMethod =
  | 'pat'
  | 'azure-identity'
  | 'azure-cli'
  | 'entra-obo';

export interface InitCliDeps {
  readonly io?: TerminalIO;
  readonly pathContext?: ClientPathContext;
  readonly env?: NodeJS.ProcessEnv;
  readonly nodeVersion?: string;
  readonly detectGitRemote?: (cwd: string) => DetectedGitRemote | undefined;
  readonly probeAzLogin?: () => {
    readonly loggedIn: boolean;
    readonly accountName?: string;
  };
  readonly probePat?: (
    input: ConnectionProbeInput,
  ) => Promise<ConnectionProbeResult>;
}

export interface DoctorCliDeps {
  readonly io?: TerminalIO;
  readonly pathContext?: ClientPathContext;
  readonly env?: NodeJS.ProcessEnv;
  readonly nodeVersion?: string;
  readonly probeAzLogin?: () => {
    readonly loggedIn: boolean;
    readonly accountName?: string;
  };
  readonly probePat?: (
    input: ConnectionProbeInput,
  ) => Promise<ConnectionProbeResult>;
}

const VALID_AUTH_METHODS = new Set<string>([
  'pat',
  'azure-identity',
  'azure-cli',
  'entra-obo',
]);

const VALID_CLIENTS = new Set<string>(TARGET_CLIENTS);

function parseInitAuthMethod(raw: string): InitAuthMethod | undefined {
  const normalized = raw.trim().toLowerCase();
  switch (normalized) {
    case 'pat':
    case 'azure-identity':
    case 'azure-cli':
    case 'entra-obo':
      return normalized;
    default:
      return undefined;
  }
}

function parseTargetClient(raw: string): TargetClient | undefined {
  const normalized = raw.trim().toLowerCase();
  for (const candidate of TARGET_CLIENTS) {
    if (candidate === normalized) {
      return candidate;
    }
  }
  return undefined;
}

function getStringOption(
  values: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = values[key];
  return typeof val === 'string' ? val : undefined;
}

function getBooleanOption(
  values: Record<string, unknown>,
  key: string,
): boolean {
  return values[key] === true;
}

function parseNodeMajor(nodeVersion: string): number {
  const match = /^v?(\d+)/.exec(nodeVersion.trim());
  return match?.[1] !== undefined ? Number.parseInt(match[1], 10) : 0;
}

function validateOrgUrlInput(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Enter an Azure DevOps organization or collection URL.';
  }
  if (/[\r\n\0]/.test(trimmed)) {
    return 'URL must not contain control characters.';
  }
  if (isPlaceholderValue(trimmed)) {
    return 'Replace the <PLACEHOLDER> text with your real organization or collection URL.';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      return 'Do not embed credentials in the URL. Provide your PAT separately.';
    }
    resolveAzureDevOpsBaseUrls(trimmed);
    return undefined;
  } catch (err) {
    return err instanceof Error
      ? err.message
      : 'Enter a valid http or https URL.';
  }
}

function normalizeOrgUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function validatePatInput(raw: string): string | undefined {
  if (!raw) {
    return 'Enter a non-empty Personal Access Token.';
  }
  if (/[\r\n\0]/.test(raw)) {
    return 'PAT must not contain newline or NUL characters.';
  }
  if (isPlaceholderValue(raw)) {
    return 'Replace the <PLACEHOLDER> text with a real Personal Access Token.';
  }
  return undefined;
}

const DOCTOR_SECRET_ENV_KEYS = [
  'AZURE_DEVOPS_PAT',
  'AZURE_DEVOPS_HTTP_AUTH_TOKEN',
  'AZURE_DEVOPS_WEBHOOK_SECRET',
  'AZURE_DEVOPS_OBO_CLIENT_SECRET',
  'AZURE_CLIENT_SECRET',
] as const;

function writePatScopeGuidance(
  io: TerminalIO,
  orgUrl: string,
  toolsets: readonly ToolsetName[],
  readOnly: boolean,
  includeProbeScopeNote: boolean,
): void {
  const lines = formatPatScopeGuidance(orgUrl, toolsets, readOnly, {
    includeProbeScopeNote,
  });
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    writeLine(io, i === 0 ? paint(io, 'cyan', line) : paint(io, 'dim', line));
  }
}

function formatInitHelp(): string {
  return [
    'Usage: npx -y @tiberriver256/mcp-server-azure-devops init [options]',
    '',
    'Interactive setup wizard that generates a self-documenting ado-mcp.env',
    'file and configures your MCP client with --config.',
    '',
    'Options:',
    '  --dry-run                Print generated files without writing to disk',
    '  --non-interactive        Run without prompts using CLI flags',
    '  --org-url <url>          Azure DevOps organization or collection URL',
    '  --auth <method>          pat, azure-identity, azure-cli, or entra-obo',
    '  --pat <token>            Personal Access Token (for non-interactive mode)',
    '  --api-version <ver>      REST API version (7.1, 7.0, 6.0, or 5.0)',
    '  --project <name>         Optional default Azure DevOps project',
    '  --client <target>        claude-desktop, cursor, vscode, claude-code,',
    '                           docker-http, or env-only',
    '  --client-config <path>   Override target client JSON config path',
    '  --toolsets <csv>         Toolsets or presets (all, pr-review, ci-debug,',
    '                           boards, core, ...)',
    '  --read-only              Enable fail-closed read-only mode',
    '  --config <path>          Destination path for ado-mcp.env',
    '  --skip-probe             Skip live Azure DevOps and Azure CLI checks',
    '  -h, --help               Show this help message',
    '',
  ].join('\n');
}

function formatDoctorHelp(): string {
  return [
    'Usage: npx -y @tiberriver256/mcp-server-azure-devops doctor [options]',
    '',
    'Verify Node.js version, ado-mcp.env file permissions, URL validity,',
    'authentication compatibility, and live Azure DevOps connectivity.',
    '',
    'Options:',
    '  --config <path>     Path to ado-mcp.env file to inspect',
    '  --skip-probe        Skip live HTTP and Azure CLI checks',
    '  -h, --help          Show this help message',
    '',
  ].join('\n');
}

function redactEnvPreview(renderedEnv: string, pat?: string): string {
  if (!pat) {
    return renderedEnv;
  }
  return renderedEnv.replace(
    /^AZURE_DEVOPS_PAT=.*$/m,
    'AZURE_DEVOPS_PAT=<REDACTED>',
  );
}

/**
 * Interactive and non-interactive setup wizard (`npx ... init`).
 * Uses pure Node.js 24 built-ins with zero third-party runtime dependencies.
 */
function isEnoentError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === 'ENOENT'
  );
}

export async function runInitCli(
  argv: string[],
  deps: InitCliDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const io = deps.io ?? createProcessTerminalIO(env);
  const pathContext = deps.pathContext ?? getDefaultPathContext();
  const nodeVersion = deps.nodeVersion ?? process.version;
  const detectGitRemote = deps.detectGitRemote ?? detectAzureDevOpsFromGitCwd;
  const probeAzLogin = deps.probeAzLogin ?? probeAzureCliLogin;
  const probePat = deps.probePat ?? probeAzureDevOpsWithPat;

  let parsedArgs: ReturnType<typeof parseArgs>;
  try {
    parsedArgs = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        'dry-run': { type: 'boolean', default: false },
        'non-interactive': { type: 'boolean', default: false },
        'org-url': { type: 'string' },
        auth: { type: 'string' },
        pat: { type: 'string' },
        'api-version': { type: 'string' },
        project: { type: 'string' },
        client: { type: 'string' },
        'client-config': { type: 'string' },
        toolsets: { type: 'string' },
        'read-only': { type: 'boolean', default: false },
        config: { type: 'string' },
        'skip-probe': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeErrorLine(io, paint(io, 'red', `Error: ${msg}`));
    writeErrorLine(io, 'Run with --help to see supported init options.');
    return 1;
  }

  const rawValues: Record<string, unknown> = parsedArgs.values;
  const opts = {
    'dry-run': getBooleanOption(rawValues, 'dry-run'),
    'non-interactive': getBooleanOption(rawValues, 'non-interactive'),
    'org-url': getStringOption(rawValues, 'org-url'),
    auth: getStringOption(rawValues, 'auth'),
    pat: getStringOption(rawValues, 'pat'),
    'api-version': getStringOption(rawValues, 'api-version'),
    project: getStringOption(rawValues, 'project'),
    client: getStringOption(rawValues, 'client'),
    'client-config': getStringOption(rawValues, 'client-config'),
    toolsets: getStringOption(rawValues, 'toolsets'),
    'read-only': getBooleanOption(rawValues, 'read-only'),
    config: getStringOption(rawValues, 'config'),
    'skip-probe': getBooleanOption(rawValues, 'skip-probe'),
    help: getBooleanOption(rawValues, 'help'),
  };

  if (opts.help) {
    io.output.write(formatInitHelp());
    return 0;
  }

  const nodeMajor = parseNodeMajor(nodeVersion);
  if (nodeMajor > 0 && nodeMajor < 24) {
    writeErrorLine(
      io,
      paint(
        io,
        'red',
        `Error: Node.js >=24.0.0 is required (detected ${nodeVersion}).`,
      ),
    );
    return 1;
  }

  const dryRun = opts['dry-run'];
  const nonInteractive = opts['non-interactive'];
  const skipProbe = opts['skip-probe'];

  if (opts.auth && !VALID_AUTH_METHODS.has(opts.auth.trim().toLowerCase())) {
    writeErrorLine(
      io,
      paint(
        io,
        'red',
        `Error: Unsupported --auth '${opts.auth}'. Use pat, azure-identity, azure-cli, or entra-obo.`,
      ),
    );
    return 1;
  }

  if (opts.client && !VALID_CLIENTS.has(opts.client.trim().toLowerCase())) {
    writeErrorLine(
      io,
      paint(
        io,
        'red',
        `Error: Unsupported --client '${opts.client}'. Use ${TARGET_CLIENTS.join(', ')}.`,
      ),
    );
    return 1;
  }

  const reader = new LineStreamReader(io.input);
  try {
    writeLine(
      io,
      paint(
        io,
        ['cyan', 'bold'],
        `Azure DevOps MCP Server Setup (v${VERSION})`,
      ),
    );
    if (dryRun) {
      writeLine(
        io,
        paint(io, 'yellow', 'Dry-run mode enabled: no files will be written.'),
      );
    }

    const detectedGit = detectGitRemote(pathContext.cwd);
    if (detectedGit) {
      const projNote = detectedGit.project
        ? ` (project: ${detectedGit.project})`
        : '';
      writeLine(
        io,
        paint(
          io,
          'dim',
          `Detected Git remote: ${detectedGit.orgUrl}${projNote}`,
        ),
      );
    }

    // 1. Platform & Organization / Collection URL
    let orgUrl: string;
    let isCloud: boolean;

    if (opts['org-url']) {
      const urlErr = validateOrgUrlInput(opts['org-url']);
      if (urlErr) {
        throw new AzureDevOpsValidationError(urlErr);
      }
      orgUrl = normalizeOrgUrl(opts['org-url']);
      isCloud = resolveAzureDevOpsBaseUrls(orgUrl).type === 'services';
    } else if (nonInteractive) {
      throw new AzureDevOpsValidationError(
        '--non-interactive requires --org-url <url>.',
      );
    } else {
      const platformChoice = await selectPrompt(io, reader, {
        message: 'Where is your Azure DevOps instance hosted?',
        defaultIndex: detectedGit ? (detectedGit.isCloud ? 1 : 0) : 0,
        choices: [
          {
            value: 'server',
            label: 'Azure DevOps Server (on-premises)',
            hint: '2019, 2020, or 2022',
          },
          {
            value: 'services',
            label: 'Azure DevOps Services (cloud)',
            hint: 'dev.azure.com',
          },
        ],
      });

      const suggestedUrl =
        detectedGit &&
        ((platformChoice === 'services' && detectedGit.isCloud) ||
          (platformChoice === 'server' && !detectedGit.isCloud))
          ? detectedGit.orgUrl
          : undefined;

      const urlLabel =
        platformChoice === 'server' ? 'Collection URL' : 'Organization URL';
      const urlPlaceholder =
        platformChoice === 'server'
          ? 'https://ado.corp:8080/tfs/DefaultCollection'
          : 'https://dev.azure.com/your-org';

      const enteredUrl = await textPrompt(io, reader, {
        message: urlLabel,
        defaultValue: suggestedUrl,
        placeholder: urlPlaceholder,
        validate: validateOrgUrlInput,
      });

      orgUrl = normalizeOrgUrl(enteredUrl);
      const resolved = resolveAzureDevOpsBaseUrls(orgUrl);
      isCloud = resolved.type === 'services';
      if (platformChoice === 'server' && isCloud) {
        writeLine(
          io,
          paint(
            io,
            'dim',
            'Note: dev.azure.com detected. Switching to Azure DevOps Services (cloud) defaults.',
          ),
        );
      } else if (platformChoice === 'services' && !isCloud) {
        writeLine(
          io,
          paint(
            io,
            'dim',
            'Note: Non-cloud host detected. Switching to Azure DevOps Server (on-premises) defaults.',
          ),
        );
      }
    }

    // 2. Toolset Scope and Read-Only Guard (collected before PAT so the wizard
    // prints exact least-privilege PAT scopes for the user's chosen toolsets)
    let toolsets: string | undefined = opts.toolsets?.trim() || undefined;
    let readOnly: boolean = opts['read-only'];

    if (!nonInteractive) {
      if (toolsets === undefined) {
        const pickedToolsets = await selectPrompt(io, reader, {
          message: 'Toolset exposure',
          defaultIndex: 0,
          choices: [
            {
              value: 'all',
              label: 'All 106 tools across 13 toolsets',
              hint: 'default',
            },
            {
              value: 'pr-review',
              label: 'pr-review preset',
              hint: 'users, projects, repositories, and pull requests',
            },
            {
              value: 'ci-debug',
              label: 'ci-debug preset',
              hint: 'projects, pipelines, and pull requests',
            },
            {
              value: 'boards',
              label: 'boards preset',
              hint: 'users, projects, work items, search, and sprints',
            },
            {
              value: 'core',
              label: 'core preset',
              hint: 'users, organizations, projects, repositories, work items, and pull requests',
            },
          ],
        });
        toolsets = pickedToolsets === 'all' ? undefined : pickedToolsets;
      }

      if (!opts['read-only']) {
        readOnly = await confirmPrompt(io, reader, {
          message:
            'Enable read-only mode (blocks all write and local file-download tools)?',
          defaultValue: false,
        });
      }
    }

    const selectedToolsets = resolveSelectedToolsets(parseCsvList(toolsets));

    // 3. Authentication Method (Server locks strictly to `pat`)
    let authMethod: InitAuthMethod;
    if (opts.auth) {
      const parsedAuth = parseInitAuthMethod(opts.auth);
      if (!parsedAuth) {
        throw new AzureDevOpsValidationError(
          `Unsupported --auth '${opts.auth}'. Use pat, azure-identity, azure-cli, or entra-obo.`,
        );
      }
      authMethod = parsedAuth;
      if (!isCloud && authMethod !== 'pat') {
        throw new AzureDevOpsValidationError(
          `Azure DevOps Server (on-premises) only supports --auth pat (received '${authMethod}').`,
        );
      }
    } else if (!isCloud) {
      authMethod = 'pat';
      writeLine(
        io,
        paint(
          io,
          'dim',
          'Authentication: Personal Access Token (pat), required for Azure DevOps Server.',
        ),
      );
    } else if (nonInteractive) {
      authMethod = opts.pat ? 'pat' : 'azure-identity';
    } else {
      authMethod = await selectPrompt<InitAuthMethod>(io, reader, {
        message: 'Authentication method',
        defaultIndex: 0,
        choices: [
          {
            value: 'azure-identity',
            label: 'Azure Identity (Recommended)',
            hint: 'uses az login or Managed Identity, no stored PAT',
          },
          {
            value: 'pat',
            label: 'Personal Access Token (pat)',
            hint: 'stored locally in mode 0600 ado-mcp.env',
          },
          {
            value: 'azure-cli',
            label: 'Azure CLI (azure-cli)',
            hint: 'uses local az account session directly',
          },
          {
            value: 'entra-obo',
            label: 'Microsoft Entra ID On-Behalf-Of (entra-obo)',
            hint: 'self-hosted stateless HTTP server per-user auth',
          },
        ],
      });
    }

    // 4. Credentials, API Version, and Live Connection Verification
    let pat: string | undefined =
      opts.pat ?? (nonInteractive ? env['AZURE_DEVOPS_PAT'] : undefined);
    let apiVersion: string | undefined =
      opts['api-version']?.trim() || undefined;
    let discoveredProjects: readonly ProbeProjectItem[] = [];
    let oboTenantId: string | undefined;
    let oboClientId: string | undefined;
    let allowedHosts: string | undefined;
    let trustedProxies: string | undefined;

    if (authMethod === 'pat') {
      if (nonInteractive) {
        if (!pat) {
          throw new AzureDevOpsValidationError(
            '--non-interactive with --auth pat requires --pat <token> or AZURE_DEVOPS_PAT.',
          );
        }
        const patErr = validatePatInput(pat);
        if (patErr) {
          throw new AzureDevOpsValidationError(patErr);
        }
        if (!skipProbe) {
          const probe = await probePat({
            orgUrl,
            pat,
            preferredApiVersion: apiVersion,
          });
          if (!probe.ok) {
            throw new AzureDevOpsValidationError(
              `${probe.reason} ${probe.hint}`,
            );
          }
          discoveredProjects = probe.projects;
          if (!isCloud) {
            apiVersion = probe.apiVersion;
          }
          writeLine(
            io,
            paint(
              io,
              'green',
              `Verified ${probe.serverLabel} (api-version=${probe.apiVersion}, ${probe.projects.length} project(s) visible).`,
            ),
          );
        } else if (!isCloud && !apiVersion) {
          apiVersion = '7.0';
        }
      } else {
        // Interactive PAT entry with least-privilege scope guidance, live probe, and retry loop
        let showScopeGuidance = !pat;
        while (true) {
          if (!pat) {
            if (showScopeGuidance) {
              writePatScopeGuidance(
                io,
                orgUrl,
                selectedToolsets,
                readOnly,
                !skipProbe,
              );
              showScopeGuidance = false;
            }
            pat = await passwordPrompt(io, reader, {
              message: 'Personal Access Token (PAT)',
              validate: validatePatInput,
            });
          } else {
            const patErr = validatePatInput(pat);
            if (patErr) {
              throw new AzureDevOpsValidationError(patErr);
            }
          }

          if (skipProbe) {
            break;
          }

          writeLine(
            io,
            paint(
              io,
              'dim',
              `Checking connection to ${formatOrgUrlForLog(orgUrl)}...`,
            ),
          );
          const probe = await probePat({
            orgUrl,
            pat,
            preferredApiVersion: apiVersion,
          });
          if (probe.ok) {
            discoveredProjects = probe.projects;
            if (!isCloud) {
              apiVersion = probe.apiVersion;
            }
            writeLine(
              io,
              paint(
                io,
                'green',
                `Connected to ${probe.serverLabel} (api-version=${probe.apiVersion}). Found ${probe.projects.length} project(s).`,
              ),
            );
            break;
          }

          writeLine(
            io,
            paint(io, 'red', `Connection check failed: ${probe.reason}`),
          );
          writeLine(io, paint(io, 'yellow', `Hint: ${probe.hint}`));
          const action = await selectPrompt(io, reader, {
            message: 'How would you like to proceed?',
            defaultIndex: 0,
            choices: [
              { value: 'retry-pat', label: 'Re-enter PAT' },
              { value: 'retry-url', label: 'Change URL and re-enter PAT' },
              {
                value: 'continue',
                label: 'Continue anyway without live verification',
              },
              { value: 'cancel', label: 'Cancel setup' },
            ],
          });
          if (action === 'cancel') {
            writeLine(io, 'Setup cancelled.');
            return 130;
          }
          if (action === 'continue') {
            break;
          }
          if (action === 'retry-url') {
            const nextUrl = await textPrompt(io, reader, {
              message: 'Organization or Collection URL',
              defaultValue: orgUrl,
              validate: validateOrgUrlInput,
            });
            orgUrl = normalizeOrgUrl(nextUrl);
            isCloud = resolveAzureDevOpsBaseUrls(orgUrl).type === 'services';
            showScopeGuidance = true;
          }
          pat = undefined;
        }

        if (!isCloud && !apiVersion) {
          apiVersion = await selectPrompt(io, reader, {
            message: 'Select your Azure DevOps Server version',
            defaultIndex: 0,
            choices: [
              {
                value: '7.0',
                label: 'Azure DevOps Server 2022',
                hint: 'api-version 7.0',
              },
              {
                value: '6.0',
                label: 'Azure DevOps Server 2020',
                hint: 'api-version 6.0',
              },
              {
                value: '5.0',
                label: 'Azure DevOps Server 2019',
                hint: 'api-version 5.0',
              },
            ],
          });
        }
      }
    } else if (authMethod === 'azure-identity' || authMethod === 'azure-cli') {
      if (!skipProbe) {
        const azStatus = probeAzLogin();
        if (azStatus.loggedIn) {
          writeLine(
            io,
            paint(
              io,
              'green',
              `Azure CLI session active (${azStatus.accountName ?? 'signed in'}).`,
            ),
          );
        } else {
          writeLine(
            io,
            paint(
              io,
              'yellow',
              'Note: No active Azure CLI login detected. Run "az login" before starting your MCP client.',
            ),
          );
        }
      }
    } else if (authMethod === 'entra-obo') {
      if (!nonInteractive) {
        writeLine(
          io,
          paint(io, 'cyan', 'Microsoft Entra ID On-Behalf-Of (OBO) checklist:'),
        );
        writeLine(
          io,
          paint(
            io,
            'dim',
            '  1. Server app registration: expose api://<SERVER_CLIENT_ID>/Mcp.Invoke and grant admin consent for Azure DevOps user_impersonation.',
          ),
        );
        writeLine(
          io,
          paint(
            io,
            'dim',
            '  2. After init writes ado-mcp.env, uncomment exactly one AZURE_DEVOPS_OBO_* credential (Managed Identity, certificate, or secret).',
          ),
        );
        oboTenantId = await textPrompt(io, reader, {
          message: 'Microsoft Entra ID tenant GUID',
          defaultValue: '<TENANT_GUID>',
        });
        oboClientId = await textPrompt(io, reader, {
          message: 'MCP server app registration client GUID',
          defaultValue: '<SERVER_CLIENT_ID>',
        });
      } else {
        oboTenantId = '<TENANT_GUID>';
        oboClientId = '<SERVER_CLIENT_ID>';
      }
    }

    // 5. Optional Default Project
    let defaultProject: string | undefined = opts.project?.trim() || undefined;
    if (defaultProject === undefined && !nonInteractive) {
      if (discoveredProjects.length > 0) {
        const maxDisplayed = discoveredProjects.slice(0, 8);
        const choices: SelectChoice<string>[] = [
          {
            value: '__none__',
            label: 'None (specify project per tool call)',
          },
          ...maxDisplayed.map((p) => ({
            value: p.name,
            label: p.name,
          })),
          {
            value: '__custom__',
            label: 'Enter another project name',
          },
        ];
        const detectedIdx = detectedGit?.project
          ? choices.findIndex(
              (c) =>
                c.value.toLowerCase() === detectedGit.project?.toLowerCase(),
            )
          : -1;
        const picked = await selectPrompt(io, reader, {
          message: 'Default Azure DevOps project (optional)',
          defaultIndex: detectedIdx >= 0 ? detectedIdx : 0,
          choices,
        });
        if (picked === '__custom__') {
          const custom = await textPrompt(io, reader, {
            message: 'Default project name (leave empty to skip)',
            defaultValue: '',
          });
          defaultProject = custom || undefined;
        } else if (picked !== '__none__') {
          defaultProject = picked;
        }
      } else {
        const entered = await textPrompt(io, reader, {
          message: 'Default project name (optional, press Enter to skip)',
          defaultValue: detectedGit?.project ?? '',
        });
        defaultProject = entered || undefined;
      }
    }

    // 6. Target Client
    let client: TargetClient;
    if (opts.client) {
      const parsedClient = parseTargetClient(opts.client);
      if (!parsedClient) {
        throw new AzureDevOpsValidationError(
          `Unsupported --client '${opts.client}'. Use ${TARGET_CLIENTS.join(', ')}.`,
        );
      }
      client = parsedClient;
    } else if (nonInteractive) {
      client = authMethod === 'entra-obo' ? 'docker-http' : 'claude-desktop';
    } else {
      client = await selectPrompt<TargetClient>(io, reader, {
        message: 'Which MCP client do you want to configure?',
        defaultIndex: authMethod === 'entra-obo' ? 4 : 0,
        choices: [
          {
            value: 'claude-desktop',
            label: 'Claude Desktop',
            hint: 'merges into claude_desktop_config.json',
          },
          {
            value: 'cursor',
            label: 'Cursor',
            hint: 'merges into .cursor/mcp.json',
          },
          {
            value: 'vscode',
            label: 'VS Code',
            hint: 'merges into .vscode/mcp.json',
          },
          {
            value: 'claude-code',
            label: 'Claude Code',
            hint: 'prints ready claude mcp add command',
          },
          {
            value: 'docker-http',
            label: 'Self-hosted HTTP / Docker',
            hint: 'prints docker run with --env-file',
          },
          {
            value: 'env-only',
            label: 'Config file only (ado-mcp.env)',
            hint: 'writes ado-mcp.env without touching client JSON',
          },
        ],
      });
    }

    if (client === 'docker-http' || authMethod === 'entra-obo') {
      if (!nonInteractive) {
        allowedHosts = await textPrompt(io, reader, {
          message: 'Public hostname for HTTP Host header check',
          defaultValue: '<PUBLIC_HOSTNAME>',
        });
        trustedProxies = await textPrompt(io, reader, {
          message: 'Trusted reverse-proxy IP or CIDR',
          defaultValue: '<PROXY_IP_OR_CIDR>',
        });
      } else {
        allowedHosts = '<PUBLIC_HOSTNAME>';
        trustedProxies = '<PROXY_IP_OR_CIDR>';
      }
    }

    // 7. Destination path for self-documenting ado-mcp.env
    const defaultEnvPath = resolveDefaultEnvFilePath(pathContext);
    let envFilePath: string;
    if (opts.config) {
      envFilePath = path.resolve(pathContext.cwd, opts.config);
    } else if (nonInteractive) {
      envFilePath = defaultEnvPath;
    } else {
      const enteredPath = await textPrompt(io, reader, {
        message: 'Save self-documenting ado-mcp.env to',
        defaultValue: defaultEnvPath,
        validate: (val) =>
          val.trim().length === 0 ? 'Enter a file path.' : undefined,
      });
      envFilePath = path.resolve(pathContext.cwd, enteredPath);
    }

    const isHttpTarget = client === 'docker-http' || authMethod === 'entra-obo';
    const templateValues: EnvTemplateValues = {
      orgUrl,
      authMethod,
      pat,
      apiVersion,
      defaultProject,
      toolsets,
      readOnly,
      ...(isHttpTarget
        ? {
            transport: 'http' as const,
            httpHost: '0.0.0.0',
            httpPort: 3000,
            httpMode:
              authMethod === 'entra-obo'
                ? ('stateless' as const)
                : ('stateful' as const),
            allowedHosts,
            trustedProxies,
            ...(authMethod !== 'entra-obo'
              ? { httpAuthToken: '<HTTP_BEARER_TOKEN>' }
              : {}),
            oboTenantId,
            oboClientId,
          }
        : {}),
    };

    const renderedEnv = renderSelfDocumentingEnvFile(templateValues);

    // 8. Compute Client Output
    const clientConfigPath =
      client === 'claude-desktop' || client === 'cursor' || client === 'vscode'
        ? opts['client-config']
          ? path.resolve(pathContext.cwd, opts['client-config'])
          : resolveClientConfigPath(client, pathContext)
        : undefined;

    let mergedClientJson: string | undefined;
    let dryRunCorruptWarning: string | undefined;
    if (
      clientConfigPath &&
      (client === 'claude-desktop' ||
        client === 'cursor' ||
        client === 'vscode')
    ) {
      let existingRaw: string | undefined;
      try {
        existingRaw = fs.readFileSync(clientConfigPath, 'utf8');
      } catch (err) {
        if (!isEnoentError(err)) {
          throw err;
        }
      }
      try {
        mergedClientJson = mergeClientMcpConfig(existingRaw, client, {
          envFilePath,
        });
      } catch (err) {
        if (dryRun && err instanceof AzureDevOpsValidationError) {
          dryRunCorruptWarning = `Existing ${clientConfigPath} is not valid JSON. Showing a standalone snippet instead.`;
          mergedClientJson = mergeClientMcpConfig(undefined, client, {
            envFilePath,
          });
        } else {
          throw err;
        }
      }
    }

    // 9. Dry-Run Preview or Atomic Disk Writes
    writeLine(io);
    if (dryRun) {
      writeLine(
        io,
        paint(io, ['cyan', 'bold'], `--- Preview: ${envFilePath} ---`),
      );
      io.output.write(redactEnvPreview(renderedEnv, pat));
      if (clientConfigPath && mergedClientJson) {
        writeLine(io);
        if (dryRunCorruptWarning) {
          writeLine(
            io,
            paint(io, 'yellow', `Warning: ${dryRunCorruptWarning}`),
          );
        }
        writeLine(
          io,
          paint(io, ['cyan', 'bold'], `--- Preview: ${clientConfigPath} ---`),
        );
        io.output.write(mergedClientJson);
      } else if (client === 'claude-code') {
        writeLine(io);
        writeLine(
          io,
          paint(io, ['cyan', 'bold'], '--- Claude Code command ---'),
        );
        writeLine(io, renderClaudeCodeCommand(envFilePath));
      } else if (client === 'docker-http') {
        writeLine(io);
        writeLine(io, paint(io, ['cyan', 'bold'], '--- Docker command ---'));
        writeLine(io, renderDockerRunCommand(envFilePath));
      }
      writeLine(io);
      writeLine(
        io,
        paint(io, 'green', 'Dry run complete. No files were modified.'),
      );
      return 0;
    }

    const envWrite = writeFileAtomically(envFilePath, renderedEnv, {
      mode: 0o600,
      createBackup: true,
    });
    writeLine(
      io,
      paint(io, 'green', `Wrote ${envWrite.path} (mode 0600 on POSIX).`),
    );
    if (envWrite.backupPath) {
      writeLine(io, paint(io, 'dim', `Backup saved to ${envWrite.backupPath}`));
    }

    if (clientConfigPath && mergedClientJson) {
      const clientWrite = writeFileAtomically(
        clientConfigPath,
        mergedClientJson,
        { createBackup: true },
      );
      writeLine(io, paint(io, 'green', `Updated ${clientWrite.path}`));
      if (clientWrite.backupPath) {
        writeLine(
          io,
          paint(io, 'dim', `Backup saved to ${clientWrite.backupPath}`),
        );
      }
    } else if (client === 'claude-code') {
      writeLine(io);
      writeLine(io, 'Run this command to register the server in Claude Code:');
      writeLine(io, `  ${renderClaudeCodeCommand(envFilePath)}`);
    } else if (client === 'docker-http') {
      writeLine(io);
      writeLine(io, 'Run these commands to start the HTTP container:');
      writeLine(io, renderDockerRunCommand(envFilePath));
    }

    if (isHttpTarget) {
      writeLine(io);
      if (authMethod === 'entra-obo') {
        writeLine(
          io,
          paint(
            io,
            'yellow',
            'Before starting HTTP: replace <PLACEHOLDER> values in ado-mcp.env and uncomment exactly one AZURE_DEVOPS_OBO_* app credential.',
          ),
        );
      } else {
        writeLine(
          io,
          paint(
            io,
            'yellow',
            'Before starting HTTP: replace <HTTP_BEARER_TOKEN>, <PUBLIC_HOSTNAME>, and <PROXY_IP_OR_CIDR> in ado-mcp.env.',
          ),
        );
      }
    }

    writeLine(io);
    if (client === 'docker-http') {
      writeLine(
        io,
        'Next step: start the container and verify GET /healthz, GET /readyz, and POST /mcp.',
      );
    } else if (client === 'env-only') {
      writeLine(
        io,
        `Next step: pass --config ${quotePosixShellArg(envFilePath)} in your MCP client configuration.`,
      );
    } else {
      writeLine(
        io,
        'Next step: restart your MCP client and ask it to call list_projects.',
      );
    }
    writeLine(
      io,
      `To re-check your setup at any time: npx -y @tiberriver256/mcp-server-azure-devops doctor --config ${quotePosixShellArg(envFilePath)}`,
    );
    return 0;
  } finally {
    reader.detach();
  }
}

/**
 * Diagnostic command (`npx ... doctor`) verifying Node version, ado-mcp.env
 * permissions, URL/auth compatibility, and live Azure DevOps reachability.
 */
export async function runDoctorCli(
  argv: string[],
  deps: DoctorCliDeps = {},
): Promise<number> {
  const baseEnv = deps.env ?? process.env;
  const io = deps.io ?? createProcessTerminalIO(baseEnv);
  const pathContext = deps.pathContext ?? getDefaultPathContext();
  const nodeVersion = deps.nodeVersion ?? process.version;
  const probeAzLogin = deps.probeAzLogin ?? probeAzureCliLogin;
  const probePat = deps.probePat ?? probeAzureDevOpsWithPat;

  let parsedArgs: ReturnType<typeof parseArgs>;
  try {
    parsedArgs = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        config: { type: 'string' },
        'skip-probe': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeErrorLine(io, paint(io, 'red', `Error: ${msg}`));
    writeErrorLine(io, 'Run with --help to see supported doctor options.');
    return 1;
  }

  const rawDoctorValues: Record<string, unknown> = parsedArgs.values;
  const opts = {
    config: getStringOption(rawDoctorValues, 'config'),
    'skip-probe': getBooleanOption(rawDoctorValues, 'skip-probe'),
    help: getBooleanOption(rawDoctorValues, 'help'),
  };

  if (opts.help) {
    io.output.write(formatDoctorHelp());
    return 0;
  }

  let failures = 0;
  const pass = (msg: string): void =>
    writeLine(io, `${paint(io, 'green', '[OK]')} ${msg}`);
  const warn = (msg: string): void =>
    writeLine(io, `${paint(io, 'yellow', '[WARN]')} ${msg}`);
  const fail = (msg: string): void => {
    failures += 1;
    writeLine(io, `${paint(io, 'red', '[FAIL]')} ${msg}`);
  };

  writeLine(
    io,
    paint(io, ['cyan', 'bold'], `Azure DevOps MCP Server Doctor (v${VERSION})`),
  );

  // 1. Node.js version
  const nodeMajor = parseNodeMajor(nodeVersion);
  if (nodeMajor >= 24) {
    pass(`Node.js ${nodeVersion} meets >=24.0.0.`);
  } else {
    fail(`Node.js ${nodeVersion} is unsupported. Upgrade to Node.js >=24.0.0.`);
  }

  // 2. Locate and parse env file (without mutating global process.env)
  const explicitEnvFile =
    opts.config ?? (baseEnv['AZURE_DEVOPS_ENV_FILE']?.trim() || undefined);
  const candidateEnvFile = explicitEnvFile
    ? path.resolve(pathContext.cwd, explicitEnvFile)
    : (() => {
        const defaultUserFile = resolveDefaultEnvFilePath(pathContext);
        if (fs.existsSync(defaultUserFile)) {
          return defaultUserFile;
        }
        const localDotEnv = path.resolve(pathContext.cwd, '.env');
        return fs.existsSync(localDotEnv) ? localDotEnv : undefined;
      })();

  const effectiveEnv: Record<string, string | undefined> = {};
  if (candidateEnvFile) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(candidateEnvFile, 'r');
      const content = fs.readFileSync(fd, 'utf8');
      const parsed = parseEnv(content);
      for (const [k, v] of Object.entries(parsed)) {
        effectiveEnv[k] = v;
      }
      pass(`Loaded environment file: ${candidateEnvFile}`);

      if (pathContext.platform !== 'win32') {
        const stat = fs.fstatSync(fd);
        const groupOrWorld = stat.mode & 0o077;
        const hasSecret = DOCTOR_SECRET_ENV_KEYS.some((key) =>
          Boolean(effectiveEnv[key]?.trim()),
        );
        if (groupOrWorld !== 0 && hasSecret) {
          warn(
            `File ${candidateEnvFile} has broad permissions (${(stat.mode & 0o777).toString(8)}). Run: chmod 600 ${quotePosixShellArg(candidateEnvFile)}`,
          );
        } else {
          pass(`Permissions on ${candidateEnvFile} are restricted.`);
        }
      }
    } catch (err) {
      if (isEnoentError(err)) {
        fail(`Environment file not found: ${candidateEnvFile}`);
      } else {
        const safe = redactSecrets(
          err instanceof Error ? err.message : String(err),
        );
        fail(`Could not read ${candidateEnvFile}: ${safe}`);
      }
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error on already-closed descriptor
        }
      }
    }
  } else {
    warn(
      'No ado-mcp.env or .env file found. Checking process environment only.',
    );
  }

  // Process env overrides file env (same precedence as process.loadEnvFile)
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined) {
      effectiveEnv[k] = v;
    }
  }

  // 3. Validate NODE_EXTRA_CA_CERTS if configured
  const extraCaCerts = effectiveEnv['NODE_EXTRA_CA_CERTS']?.trim();
  if (extraCaCerts) {
    if (isPlaceholderValue(extraCaCerts)) {
      fail(
        'NODE_EXTRA_CA_CERTS still contains a <PLACEHOLDER> value. Point it to a PEM CA bundle file.',
      );
    } else {
      try {
        fs.accessSync(extraCaCerts, fs.constants.R_OK);
        pass(`Custom CA bundle readable: ${extraCaCerts}`);
      } catch {
        fail(
          `NODE_EXTRA_CA_CERTS file is missing or unreadable: ${extraCaCerts}`,
        );
      }
    }
  }

  // 4. Validate AZURE_DEVOPS_ORG_URL
  const orgUrl = effectiveEnv['AZURE_DEVOPS_ORG_URL']?.trim() ?? '';
  let isCloud = true;
  if (!orgUrl) {
    fail(
      'AZURE_DEVOPS_ORG_URL is not set. Run "npx -y @tiberriver256/mcp-server-azure-devops init".',
    );
  } else if (isPlaceholderValue(orgUrl)) {
    fail(
      `AZURE_DEVOPS_ORG_URL still contains a <PLACEHOLDER> value (${formatOrgUrlForLog(orgUrl)}). Replace it with your real organization or collection URL.`,
    );
  } else {
    try {
      const parsedUrl = new URL(orgUrl);
      if (parsedUrl.username || parsedUrl.password) {
        fail(
          'AZURE_DEVOPS_ORG_URL must not contain embedded credentials. Move secrets to AZURE_DEVOPS_PAT.',
        );
      } else {
        const resolved = resolveAzureDevOpsBaseUrls(orgUrl);
        isCloud = resolved.type === 'services';
        pass(
          `Organization URL valid: ${formatOrgUrlForLog(orgUrl)} (${isCloud ? 'Services' : 'Server'}).`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      fail(`Invalid AZURE_DEVOPS_ORG_URL: ${msg}`);
    }
  }

  // 5. Validate toolsets and read-only configuration
  let doctorToolsets: readonly ToolsetName[] = resolveSelectedToolsets();
  let doctorReadOnly = false;
  try {
    doctorToolsets = resolveSelectedToolsets(
      parseCsvList(effectiveEnv['AZURE_DEVOPS_TOOLSETS']),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    fail(`Invalid AZURE_DEVOPS_TOOLSETS: ${msg}`);
  }
  try {
    doctorReadOnly =
      parseBooleanOption(
        effectiveEnv['AZURE_DEVOPS_READ_ONLY'],
        'AZURE_DEVOPS_READ_ONLY',
      ) ?? false;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    fail(`Invalid AZURE_DEVOPS_READ_ONLY: ${msg}`);
  }

  // 6. Validate auth method & compatibility
  const rawAuth =
    effectiveEnv['AZURE_DEVOPS_AUTH_METHOD']?.trim().toLowerCase() ||
    'azure-identity';
  if (!VALID_AUTH_METHODS.has(rawAuth)) {
    fail(
      `Unsupported AZURE_DEVOPS_AUTH_METHOD='${rawAuth}'. Expected pat, azure-identity, azure-cli, or entra-obo.`,
    );
  } else if (!isCloud && rawAuth !== 'pat') {
    fail(
      `Azure DevOps Server only supports AZURE_DEVOPS_AUTH_METHOD=pat (currently '${rawAuth}').`,
    );
  } else {
    pass(`Authentication method: ${rawAuth}`);
  }

  // 7. Validate HTTP placeholder settings when transport=http
  const transport =
    effectiveEnv['AZURE_DEVOPS_TRANSPORT']?.trim().toLowerCase() || 'stdio';
  if (transport === 'http') {
    for (const httpKey of [
      'AZURE_DEVOPS_HTTP_AUTH_TOKEN',
      'AZURE_DEVOPS_ALLOWED_HOSTS',
      'AZURE_DEVOPS_TRUSTED_PROXIES',
    ] as const) {
      const value = effectiveEnv[httpKey]?.trim();
      if (value && isPlaceholderValue(value)) {
        fail(
          `${httpKey} still contains a <PLACEHOLDER> value. Replace it before starting HTTP mode.`,
        );
      }
    }
  }

  // 8. Auth-specific checks & live probe
  if (rawAuth === 'pat') {
    const pat = effectiveEnv['AZURE_DEVOPS_PAT']?.trim();
    if (!pat) {
      fail('AZURE_DEVOPS_PAT is missing for pat authentication.');
    } else if (isPlaceholderValue(pat)) {
      fail(
        'AZURE_DEVOPS_PAT still contains a <PLACEHOLDER> value. Replace it with a real Personal Access Token.',
      );
    } else if (!opts['skip-probe'] && orgUrl && failures === 0) {
      const probe = await probePat({
        orgUrl,
        pat,
        preferredApiVersion:
          effectiveEnv['AZURE_DEVOPS_API_VERSION']?.trim() || undefined,
      });
      if (probe.ok) {
        pass(
          `Live connection verified: ${probe.serverLabel} (api-version=${probe.apiVersion}, ${probe.projects.length} project(s) visible).`,
        );
      } else {
        fail(`${probe.reason} ${probe.hint}`);
        if (
          probe.status === 403 ||
          probe.status === 401 ||
          probe.status === 203
        ) {
          writePatScopeGuidance(
            io,
            orgUrl,
            doctorToolsets,
            doctorReadOnly,
            true,
          );
        }
      }
    } else {
      pass('AZURE_DEVOPS_PAT is set.');
    }
  } else if (rawAuth === 'azure-identity' || rawAuth === 'azure-cli') {
    if (!opts['skip-probe']) {
      const az = probeAzLogin();
      if (az.loggedIn) {
        pass(`Azure CLI session active (${az.accountName ?? 'signed in'}).`);
      } else {
        warn(
          'No active Azure CLI session found. Run "az login" or configure AZURE_TENANT_ID/AZURE_CLIENT_ID/AZURE_CLIENT_SECRET.',
        );
      }
    }
  } else if (rawAuth === 'entra-obo') {
    const mode =
      effectiveEnv['AZURE_DEVOPS_HTTP_MODE']?.trim().toLowerCase() ||
      'stateful';
    if (transport !== 'http' || mode !== 'stateless') {
      fail(
        'entra-obo requires AZURE_DEVOPS_TRANSPORT=http and AZURE_DEVOPS_HTTP_MODE=stateless.',
      );
    } else {
      pass('entra-obo HTTP stateless transport settings are valid.');
    }
    const tenantId = effectiveEnv['AZURE_DEVOPS_OBO_TENANT_ID']?.trim();
    const clientId = effectiveEnv['AZURE_DEVOPS_OBO_CLIENT_ID']?.trim();
    if (!tenantId || !clientId) {
      fail(
        'entra-obo requires AZURE_DEVOPS_OBO_TENANT_ID and AZURE_DEVOPS_OBO_CLIENT_ID.',
      );
    } else if (isPlaceholderValue(tenantId) || isPlaceholderValue(clientId)) {
      fail(
        'AZURE_DEVOPS_OBO_TENANT_ID and AZURE_DEVOPS_OBO_CLIENT_ID still contain <PLACEHOLDER> values.',
      );
    } else {
      pass('entra-obo tenant and client IDs are set.');
    }

    const oboCredEntries = [
      [
        'AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID',
        effectiveEnv['AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID']?.trim(),
      ],
      [
        'AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH',
        effectiveEnv['AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH']?.trim(),
      ],
      [
        'AZURE_DEVOPS_OBO_CLIENT_SECRET',
        effectiveEnv['AZURE_DEVOPS_OBO_CLIENT_SECRET']?.trim(),
      ],
    ].filter((entry): entry is [string, string] => Boolean(entry[1]));

    if (oboCredEntries.length === 0) {
      fail(
        'entra-obo requires exactly one app credential: AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID, AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH, or AZURE_DEVOPS_OBO_CLIENT_SECRET.',
      );
    } else if (oboCredEntries.length > 1) {
      fail(
        `entra-obo allows only one app credential; found ${oboCredEntries.map(([k]) => k).join(', ')}.`,
      );
    } else {
      const firstCred = oboCredEntries[0];
      if (firstCred !== undefined) {
        const [credKey, credVal] = firstCred;
        if (isPlaceholderValue(credVal)) {
          fail(
            `${credKey} still contains a <PLACEHOLDER> value. Replace it with a real credential.`,
          );
        } else if (credKey === 'AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH') {
          try {
            fs.accessSync(credVal, fs.constants.R_OK);
            pass(`entra-obo certificate file readable: ${credVal}`);
          } catch {
            fail(
              `AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH is missing or unreadable: ${credVal}`,
            );
          }
        } else {
          pass(`entra-obo app credential configured (${credKey}).`);
        }
      }
    }
  }

  writeLine(io);
  if (failures === 0) {
    writeLine(io, paint(io, 'green', 'Doctor checks passed.'));
    return 0;
  }
  writeLine(
    io,
    paint(
      io,
      'red',
      `Doctor found ${failures} issue(s). Fix them and re-run doctor.`,
    ),
  );
  return 1;
}
