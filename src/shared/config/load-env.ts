import { AzureDevOpsValidationError } from '../errors/index.ts';

export interface LoadEnvFileOptions {
  /**
   * When true, throw a validation error if the specified file does not exist
   * (used for explicit `--config` or `AZURE_DEVOPS_ENV_FILE` paths).
   */
  readonly required?: boolean;
}

/**
 * Zero-dependency .env loader backed by Node.js 22+ native process.loadEnvFile().
 * Preserves existing process.env values (same precedence as dotenv) and
 * silently ignores missing default .env files unless `required: true`.
 */
export function loadEnvFile(
  filePath?: string,
  options: LoadEnvFileOptions = {},
): boolean {
  try {
    if (filePath !== undefined) {
      process.loadEnvFile(filePath);
    } else {
      process.loadEnvFile();
    }
    return true;
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      if (options.required && filePath !== undefined) {
        throw new AzureDevOpsValidationError(
          `Environment file not found: '${filePath}'`,
        );
      }
      return false;
    }
    throw error;
  }
}
