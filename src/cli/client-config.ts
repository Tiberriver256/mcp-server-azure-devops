import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AzureDevOpsValidationError } from '../shared/errors/index.ts';

export const TARGET_CLIENTS = [
  'claude-desktop',
  'cursor',
  'vscode',
  'claude-code',
  'docker-http',
  'env-only',
] as const;

export type TargetClient = (typeof TARGET_CLIENTS)[number];

export interface ClientPathContext {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

export function getDefaultPathContext(): ClientPathContext {
  return {
    platform: process.platform,
    homeDir: os.homedir(),
    cwd: process.cwd(),
    env: process.env,
  };
}

/**
 * Default path for the Squid-style self-documenting `ado-mcp.env` file.
 * Stored outside the project workspace by default so PATs are never committed.
 */
export function resolveDefaultEnvFilePath(
  ctx: ClientPathContext = getDefaultPathContext(),
): string {
  if (ctx.platform === 'win32') {
    const appData =
      ctx.env['APPDATA'] || path.win32.join(ctx.homeDir, 'AppData', 'Roaming');
    return path.win32.join(appData, 'ado-mcp', 'ado-mcp.env');
  }
  const xdg = ctx.env['XDG_CONFIG_HOME']?.trim();
  if (xdg) {
    return path.posix.join(xdg, 'ado-mcp', 'ado-mcp.env');
  }
  return path.join(ctx.homeDir, '.config', 'ado-mcp', 'ado-mcp.env');
}

/**
 * Resolve the target JSON config file path for file-backed MCP clients.
 * Returns `undefined` for command-based targets (`claude-code`, `docker-http`, `env-only`).
 */
export function resolveClientConfigPath(
  client: TargetClient,
  ctx: ClientPathContext = getDefaultPathContext(),
): string | undefined {
  switch (client) {
    case 'claude-desktop': {
      if (ctx.platform === 'darwin') {
        return path.posix.join(
          ctx.homeDir,
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json',
        );
      }
      if (ctx.platform === 'win32') {
        const appData =
          ctx.env['APPDATA'] ||
          path.win32.join(ctx.homeDir, 'AppData', 'Roaming');
        return path.win32.join(appData, 'Claude', 'claude_desktop_config.json');
      }
      const xdg = ctx.env['XDG_CONFIG_HOME']?.trim();
      const base = xdg || path.posix.join(ctx.homeDir, '.config');
      return path.posix.join(base, 'Claude', 'claude_desktop_config.json');
    }
    case 'cursor':
      return path.join(ctx.cwd, '.cursor', 'mcp.json');
    case 'vscode':
      return path.join(ctx.cwd, '.vscode', 'mcp.json');
    case 'claude-code':
    case 'docker-http':
    case 'env-only':
      return undefined;
  }
}

export interface ClientServerEntryOptions {
  readonly serverName?: string;
  readonly envFilePath: string;
  readonly extraArgs?: readonly string[];
}

export function buildClientServerEntry(
  client: 'claude-desktop' | 'cursor' | 'vscode',
  options: ClientServerEntryOptions,
): Record<string, unknown> {
  const args = [
    '-y',
    '@tiberriver256/mcp-server-azure-devops',
    '--config',
    options.envFilePath,
    ...(options.extraArgs ?? []),
  ];
  if (client === 'vscode') {
    return {
      type: 'stdio',
      command: 'npx',
      args,
    };
  }
  return {
    command: 'npx',
    args,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Safely merge our MCP server entry into an existing client JSON config file
 * without clobbering unrelated top-level keys or sibling MCP servers.
 * Refuses to overwrite malformed JSON so users never lose existing configs.
 */
export function mergeClientMcpConfig(
  existingRaw: string | undefined,
  client: 'claude-desktop' | 'cursor' | 'vscode',
  options: ClientServerEntryOptions,
): string {
  const serverName = options.serverName ?? 'azureDevOps';
  const rootKey = client === 'vscode' ? 'servers' : 'mcpServers';
  let root: Record<string, unknown> = {};

  if (existingRaw !== undefined && existingRaw.trim().length > 0) {
    const withoutBom = existingRaw.replace(/^\uFEFF/, '');
    let parsed: unknown;
    try {
      parsed = JSON.parse(withoutBom);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AzureDevOpsValidationError(
        `Existing client config is not valid JSON (${msg}). Fix or back up the file before running init, or run with --dry-run.`,
      );
    }
    if (!isPlainObject(parsed)) {
      throw new AzureDevOpsValidationError(
        'Existing client config root must be a JSON object. Run with --dry-run to print the snippet instead.',
      );
    }
    root = { ...parsed };
  }

  const existingSection = root[rootKey];
  if (existingSection !== undefined && !isPlainObject(existingSection)) {
    throw new AzureDevOpsValidationError(
      `Existing client config property "${rootKey}" must be a JSON object.`,
    );
  }

  const nextSection: Record<string, unknown> = {
    ...(existingSection ?? {}),
    [serverName]: buildClientServerEntry(client, options),
  };

  const merged: Record<string, unknown> = {
    ...root,
    [rootKey]: nextSection,
  };

  return `${JSON.stringify(merged, null, 2)}\n`;
}

export function quotePosixShellArg(val: string): string {
  return /[\s"'$`\\!#&*()|;<>?[\]{}~]/.test(val)
    ? `'${val.replace(/'/g, "'\\''")}'`
    : val;
}

export function renderClaudeCodeCommand(
  envFilePath: string,
  extraArgs: readonly string[] = [],
): string {
  const tail = [
    '-y',
    '@tiberriver256/mcp-server-azure-devops',
    '--config',
    quotePosixShellArg(envFilePath),
    ...extraArgs.map(quotePosixShellArg),
  ].join(' ');
  return `claude mcp add azureDevOps -- npx ${tail}`;
}

export function renderDockerRunCommand(envFilePath: string): string {
  return [
    'docker build -t ado-mcp .',
    'docker run -d --name ado-mcp -p 127.0.0.1:3000:3000 \\',
    `  --env-file ${quotePosixShellArg(envFilePath)} \\`,
    '  ado-mcp',
  ].join('\n');
}

export interface AtomicWriteResult {
  readonly path: string;
  readonly backupPath?: string | undefined;
}

/**
 * Write a file atomically via temp-file + rename, creating a `.bak` backup
 * when overwriting an existing file and setting restrictive permissions when requested.
 */
export function writeFileAtomically(
  targetPath: string,
  content: string,
  options: { readonly mode?: number; readonly createBackup?: boolean } = {},
): AtomicWriteResult {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });

  let backupPath: string | undefined;
  if (options.createBackup && fs.existsSync(targetPath)) {
    backupPath = `${targetPath}.bak`;
    fs.copyFileSync(targetPath, backupPath);
    if (options.mode !== undefined && process.platform !== 'win32') {
      try {
        fs.chmodSync(backupPath, options.mode);
      } catch {
        // Ignore chmod errors on filesystems that do not support POSIX modes
      }
    }
  }

  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, content, {
    encoding: 'utf8',
    mode: options.mode,
  });
  if (options.mode !== undefined && process.platform !== 'win32') {
    try {
      fs.chmodSync(tmpPath, options.mode);
    } catch {
      // Ignore chmod errors on unsupported filesystems
    }
  }
  fs.renameSync(tmpPath, targetPath);

  return { path: targetPath, backupPath };
}
