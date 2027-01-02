import type {
  ArtifactResource,
  BuildArtifact,
} from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import type { FileContainerItem } from 'azure-devops-node-api/interfaces/FileContainerInterfaces.js';
import { AzureDevOpsResourceNotFoundError } from '../../shared/errors/azure-devops-errors.ts';
import type { PipelineArtifactItem, PipelineRunArtifact } from './types.ts';

export interface ArtifactContainerInfo {
  containerId?: number | undefined;
  rootPath?: string | undefined;
}

export interface ArtifactZipEntry {
  readonly name: string;
  readonly isDirectory: boolean;
  readonly uncompressedSize?: number;
}

export interface ArtifactZipArchiveLike<
  TEntry extends ArtifactZipEntry = ArtifactZipEntry,
> {
  readonly entries?: readonly TEntry[];
  findEntry?(name: string): TEntry | undefined;
}

export interface ArtifactItemsBatch {
  readonly items?: readonly PipelineArtifactItem[];
  readonly truncated?: boolean;
}

export const MAX_ITEMS_PER_ARTIFACT = 200;

const CONTAINER_ITEM_TYPE_FOLDER = 1;

export function extractContainerInfo(
  resource?: ArtifactResource,
): ArtifactContainerInfo {
  const data = resource?.data;
  if (typeof data !== 'string' || data.length === 0) {
    return {};
  }

  const segments = data.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 2) {
    return {};
  }

  const containerId = Number.parseInt(segments[1] ?? '', 10);
  if (Number.isNaN(containerId)) {
    return {};
  }

  const rootPath = segments.slice(2).join('/');

  return {
    containerId,
    rootPath: rootPath.length > 0 ? rootPath : undefined,
  };
}

export function mapBuildArtifact(artifact: BuildArtifact): PipelineRunArtifact {
  const resource = artifact.resource;
  const { containerId, rootPath } = extractContainerInfo(resource);

  return {
    name: artifact.name ?? 'unknown',
    type: resource?.type,
    source: artifact.source,
    downloadUrl: resource?.downloadUrl,
    resourceUrl: resource?.url,
    containerId,
    rootPath,
  };
}

function normalizePathSegment(segment: string): string {
  return segment.replace(/^[\\/]+|[\\/]+$/g, '');
}

function normalizeFullPath(filePath: string): string {
  return filePath.replace(/\\+/g, '/').replace(/^\/+/, '');
}

export function makeRelativePath(filePath: string, prefixes: string[]): string {
  const normalized = normalizeFullPath(filePath);
  const filteredPrefixes = prefixes
    .map((prefix) => normalizePathSegment(prefix))
    .filter((prefix) => prefix.length > 0)
    .sort((a, b) => b.length - a.length);

  for (const prefix of filteredPrefixes) {
    if (normalized === prefix) {
      return '';
    }
    if (normalized.startsWith(`${prefix}/`)) {
      return normalized.slice(prefix.length + 1);
    }
  }

  return normalized;
}

export function mapContainerItems(
  items: readonly FileContainerItem[],
  artifact: PipelineRunArtifact,
  maxItems: number = MAX_ITEMS_PER_ARTIFACT,
): { items: PipelineArtifactItem[]; truncated: boolean } {
  const basePrefixes = [artifact.rootPath, artifact.name].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );

  const uniquePaths = new Set<string>();
  const mapped: PipelineArtifactItem[] = [];
  let truncated = false;

  for (const item of items) {
    const relative = makeRelativePath(item.path, basePrefixes);
    if (relative.length === 0 || uniquePaths.has(relative)) {
      continue;
    }
    uniquePaths.add(relative);

    mapped.push({
      path: relative,
      itemType:
        (item.itemType as number | undefined) === CONTAINER_ITEM_TYPE_FOLDER
          ? 'folder'
          : 'file',
      size: item.fileLength,
    });

    if (mapped.length >= maxItems) {
      truncated = true;
      break;
    }
  }

  mapped.sort((a, b) => a.path.localeCompare(b.path));

  return {
    items: mapped,
    truncated,
  };
}

export function mapZipArtifactEntries(
  entries: readonly ArtifactZipEntry[],
  artifact: PipelineRunArtifact,
  maxItems: number = MAX_ITEMS_PER_ARTIFACT,
): { items: PipelineArtifactItem[]; truncated: boolean } {
  const basePrefixes = [artifact.name, artifact.rootPath].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );

  const itemsByPath = new Map<string, PipelineArtifactItem>();
  let fileCount = 0;
  let hitLimit = false;

  for (const entry of entries) {
    if (hitLimit) {
      break;
    }

    const relative = makeRelativePath(entry.name, basePrefixes);
    if (relative.length === 0) {
      continue;
    }

    if (entry.isDirectory) {
      const folderPath = relative.replace(/\/+$/, '');
      if (folderPath.length > 0 && !itemsByPath.has(folderPath)) {
        itemsByPath.set(folderPath, { path: folderPath, itemType: 'folder' });
      }
      continue;
    }

    // Ensure parent folders are recorded even when the archive omits explicit directory entries
    const segments = relative.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      const folder = segments.slice(0, i).join('/');
      if (!itemsByPath.has(folder)) {
        itemsByPath.set(folder, { path: folder, itemType: 'folder' });
      }
    }

    itemsByPath.set(relative, {
      path: relative,
      itemType: 'file',
      size: entry.uncompressedSize,
    });
    fileCount += 1;

    if (fileCount >= maxItems) {
      hitLimit = true;
    }
  }

  const combined = Array.from(itemsByPath.values()).sort((a, b) =>
    a.path.localeCompare(b.path),
  );

  const truncated = hitLimit || combined.length > maxItems;
  return {
    items: truncated ? combined.slice(0, maxItems) : combined,
    truncated,
  };
}

export function mergeArtifactItemResults(
  artifact: PipelineRunArtifact,
  batches: readonly ArtifactItemsBatch[],
  maxItems: number = MAX_ITEMS_PER_ARTIFACT,
): PipelineRunArtifact {
  const merged = new Map<string, PipelineArtifactItem>();
  let truncated = false;

  for (const result of batches) {
    if (!result.items || result.items.length === 0) {
      continue;
    }
    for (const item of result.items) {
      merged.set(item.path, item);
    }
    truncated = truncated || Boolean(result.truncated);
  }

  if (merged.size === 0) {
    return artifact;
  }

  const uniqueItems = Array.from(merged.values()).sort((a, b) =>
    a.path.localeCompare(b.path),
  );

  return {
    ...artifact,
    items:
      uniqueItems.length > maxItems
        ? uniqueItems.slice(0, maxItems)
        : uniqueItems,
    itemsTruncated: truncated || uniqueItems.length > maxItems || undefined,
  };
}

export function normalizeArtifactPath(artifactPath: string): {
  artifactName: string;
  relativePath: string;
} {
  const trimmed = artifactPath.trim();
  if (trimmed.length === 0) {
    throw new AzureDevOpsResourceNotFoundError(
      'Artifact path must include the artifact name and file path.',
    );
  }

  const sanitized = trimmed.replace(/^[\\/]+/, '').replace(/[\\/]+$/, '');
  const segments = sanitized
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0);

  const artifactName = segments.shift();
  if (!artifactName) {
    throw new AzureDevOpsResourceNotFoundError(
      'Artifact path must include the artifact name and file path.',
    );
  }

  if (segments.length === 0) {
    throw new AzureDevOpsResourceNotFoundError(
      'Please specify a file path inside the artifact (e.g. <artifact>/<path/to/file>).',
    );
  }

  return {
    artifactName,
    relativePath: segments.join('/'),
  };
}

function joinPaths(...parts: Array<string | undefined>): string {
  return parts
    .filter(
      (part): part is string => typeof part === 'string' && part.length > 0,
    )
    .map((part) => part.replace(/^[\\/]+|[\\/]+$/g, ''))
    .filter((part) => part.length > 0)
    .join('/');
}

export function buildContainerPathCandidates(
  artifactName: string,
  rootPath: string | undefined,
  relativePath: string,
): string[] {
  const normalizedRelative = relativePath.replace(/^[\\/]+/, '');
  const normalizedRoot = joinPaths(rootPath);
  const normalizedArtifact = joinPaths(artifactName);
  const candidates = new Set<string>();

  if (normalizedRoot.length > 0) {
    candidates.add(joinPaths(normalizedRoot, normalizedRelative));
  }
  if (normalizedArtifact.length > 0) {
    candidates.add(joinPaths(normalizedArtifact, normalizedRelative));
  }
  if (normalizedRoot.length > 0 && normalizedArtifact.length > 0) {
    candidates.add(
      joinPaths(normalizedRoot, normalizedArtifact, normalizedRelative),
    );
    candidates.add(
      joinPaths(normalizedArtifact, normalizedRoot, normalizedRelative),
    );
  }
  candidates.add(normalizedRelative);

  return Array.from(candidates).filter((candidate) => candidate.length > 0);
}

function normalizeZipPath(filePath: string): string {
  return filePath.replace(/^[\\/]+|[\\/]+$/g, '').replace(/\\+/g, '/');
}

export function selectZipEntry<TEntry extends ArtifactZipEntry>(
  zip: ArtifactZipArchiveLike<TEntry>,
  relativePath: string,
  artifactName: string,
  rootPath?: string,
): TEntry | null {
  const normalized = normalizeZipPath(relativePath);
  const normalizedArtifactName = artifactName
    ? normalizeZipPath(artifactName)
    : '';
  const normalizedRootPath = rootPath ? normalizeZipPath(rootPath) : '';
  const candidates = [normalized];

  if (normalizedArtifactName) {
    candidates.push(`${normalizedArtifactName}/${normalized}`);
  }

  if (normalizedRootPath) {
    candidates.push(`${normalizedRootPath}/${normalized}`);
    if (normalizedArtifactName) {
      candidates.push(
        `${normalizedArtifactName}/${normalizedRootPath}/${normalized}`,
      );
    }
  }

  const fileEntries: Array<{ entry: TEntry; normalizedName: string }> = [];
  const fileEntriesByNormalizedName = new Map<string, TEntry>();
  for (const entry of zip.entries ?? []) {
    if (entry.isDirectory) {
      continue;
    }
    const normalizedName = normalizeZipPath(entry.name);
    fileEntries.push({ entry, normalizedName });
    if (!fileEntriesByNormalizedName.has(normalizedName)) {
      fileEntriesByNormalizedName.set(normalizedName, entry);
    }
  }

  for (const candidate of candidates) {
    const exact = zip.findEntry?.(candidate);
    if (exact && !exact.isDirectory) {
      return exact;
    }
    const normalizedMatch = fileEntriesByNormalizedName.get(candidate);
    if (normalizedMatch) {
      return normalizedMatch;
    }
  }

  const suffix = `/${normalized}`;
  const fallbackMatches = fileEntries.filter(
    (item) =>
      item.normalizedName === normalized ||
      item.normalizedName.endsWith(suffix),
  );

  if (fallbackMatches.length > 0) {
    fallbackMatches.sort(
      (a, b) => a.normalizedName.length - b.normalizedName.length,
    );
    return fallbackMatches[0]?.entry ?? null;
  }

  return null;
}
