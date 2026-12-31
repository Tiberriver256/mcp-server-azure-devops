import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { getCallSites } from 'util';

declare const __ADO_MCP_BUNDLED_VERSION__: string | undefined;

const EXPECTED_PACKAGE_NAME = '@tiberriver256/mcp-server-azure-devops';

function getCurrentDir(): string {
  const globalDirname: unknown = Object.getOwnPropertyDescriptor(
    globalThis,
    '__dirname',
  )?.value;
  if (typeof __dirname === 'string' && __dirname !== globalDirname) {
    return __dirname;
  }
  const scriptName = getCallSites(1)[0]?.scriptName;
  if (scriptName) {
    const filePath = scriptName.startsWith('file://')
      ? fileURLToPath(scriptName)
      : scriptName;
    return dirname(filePath);
  }
  return resolve(process.cwd(), 'src/shared/config');
}

function tryReadVersionAt(pkgPath: string): {
  version: string;
  matchesName: boolean;
} | null {
  try {
    const raw = readFileSync(pkgPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      typeof parsed.version === 'string' &&
      parsed.version.length > 0
    ) {
      const name =
        'name' in parsed && typeof parsed.name === 'string' ? parsed.name : '';
      return {
        version: parsed.version,
        matchesName: name === EXPECTED_PACKAGE_NAME,
      };
    }
  } catch {
    // Missing or unreadable package.json at this ancestor depth
  }
  return null;
}

function readPackageVersion(): string {
  if (
    typeof __ADO_MCP_BUNDLED_VERSION__ === 'string' &&
    __ADO_MCP_BUNDLED_VERSION__.length > 0
  ) {
    return __ADO_MCP_BUNDLED_VERSION__;
  }

  let dir = getCurrentDir();
  let fallbackVersion: string | undefined;
  for (let depth = 0; depth < 6; depth += 1) {
    const found = tryReadVersionAt(resolve(dir, 'package.json'));
    if (found) {
      if (found.matchesName) {
        return found.version;
      }
      fallbackVersion ??= found.version;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return fallbackVersion ?? '0.0.0';
}

/**
 * Current version of the Azure DevOps MCP Server, sourced from package.json.
 */
export const VERSION: string = readPackageVersion();
