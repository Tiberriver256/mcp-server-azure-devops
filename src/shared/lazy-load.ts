import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

declare const __ADO_MCP_BUNDLED_CLI__: boolean | undefined;

const isBundledCli =
  typeof __ADO_MCP_BUNDLED_CLI__ === 'boolean' && __ADO_MCP_BUNDLED_CLI__;

const cjsDistRoot =
  !isBundledCli && typeof __filename === 'string'
    ? resolve(dirname(__filename), '..')
    : null;
const cjsRequire: ((id: string) => unknown) | null =
  !isBundledCli && typeof __filename === 'string'
    ? createRequire(__filename)
    : null;

/**
 * Load a module lazily without triggering Node's CJS+ESM dual-package hazard
 * when running from compiled CommonJS `dist/`.
 *
 * - In compiled `dist/` (CommonJS): resolves via `createRequire` so shared
 *   packages (`@modelcontextprotocol/sdk`, `zod`) stay on a single CJS graph.
 * - In bundled CLI (`dist/bundle/index.cjs`) and direct TypeScript execution
 *   (`node src/...`, ESM): uses native dynamic `import()`, which Rolldown
 *   code-splits into lazy CJS chunks sharing one canonical runtime graph.
 *
 * @param distRelativeOrBarePath Path relative to `dist/` (e.g. `./server-core.js`)
 *   or a bare package specifier (e.g. `@modelcontextprotocol/sdk/server/stdio.js`).
 * @param esmImport Typed dynamic import fallback for ESM execution and type inference.
 */
export async function loadLazy<T>(
  distRelativeOrBarePath: string,
  esmImport: () => Promise<T>,
): Promise<T> {
  if (!isBundledCli && cjsRequire && cjsDistRoot) {
    const target = distRelativeOrBarePath.startsWith('.')
      ? resolve(cjsDistRoot, distRelativeOrBarePath)
      : distRelativeOrBarePath;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- CJS dynamic require matches the typed esmImport module contract
    return cjsRequire(target) as T;
  }
  return await esmImport();
}

/**
 * Create a cached lazy module loader backed by `loadLazy`.
 *
 * The first invocation loads the module (deduplicating concurrent callers);
 * subsequent invocations return the cached module directly without repeating
 * path resolution or dynamic import overhead. Transient load failures clear
 * the pending state so later calls may retry.
 */
export function createLazyLoader<T>(
  distRelativeOrBarePath: string,
  esmImport: () => Promise<T>,
): () => Promise<T> {
  let cached: T | undefined;
  let pending: Promise<T> | undefined;

  return async (): Promise<T> => {
    if (cached !== undefined) {
      return cached;
    }
    if (pending === undefined) {
      pending = loadLazy(distRelativeOrBarePath, esmImport).then(
        (mod) => {
          cached = mod;
          pending = undefined;
          return mod;
        },
        (err: unknown) => {
          pending = undefined;
          throw err;
        },
      );
    }
    return await pending;
  };
}
