/**
 * Execute an async mapper over an array with a bounded concurrency limit,
 * preserving the original order of results.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const safeConcurrency = Number.isFinite(concurrency)
    ? Math.floor(concurrency)
    : 1;
  const limit = Math.max(1, Math.min(safeConcurrency, items.length));
  const results = new Array<R>(items.length);
  const iterator = items.entries();
  let aborted = false;

  const worker = async (): Promise<void> => {
    while (!aborted) {
      const next = iterator.next();
      if (next.done) {
        break;
      }
      const [current, item] = next.value;
      try {
        results[current] = await mapper(item, current);
      } catch (err) {
        aborted = true;
        throw err;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

export interface ProbeFirstOptions<R> {
  /**
   * Maximum number of concurrent fallback probes after the primary probe misses.
   */
  concurrency: number;
  /**
   * Optional cleanup callback invoked for any non-winning match (for example,
   * destroying a losing readable stream so open HTTP sockets do not leak).
   */
  onDiscard?: (result: R) => void;
}

function safeDiscard<R>(
  onDiscard: ((result: R) => void) | undefined,
  value: R,
): void {
  if (!onDiscard) {
    return;
  }
  try {
    onDiscard(value);
  } catch {
    // Ignore cleanup errors so they never mask a real match or fatal error.
  }
}

/**
 * Probe ordered candidates by priority:
 * 1. Probes the highest-priority candidate (`candidates[0]`) alone as a fast path.
 * 2. On a miss (`null` or `undefined`), evaluates remaining candidates concurrently
 *    up to `options.concurrency` and returns the highest-priority (lowest index) match.
 * 3. Invokes `options.onDiscard` for any lower-priority matches or matches resolved
 *    while aborting due to a thrown error.
 */
export async function probeFirstWithConcurrency<T, R>(
  candidates: readonly T[],
  probe: (candidate: T, index: number) => Promise<R | null | undefined>,
  options: ProbeFirstOptions<R>,
): Promise<R | null> {
  const iterator = candidates.entries();
  const first = iterator.next();
  if (first.done) {
    return null;
  }

  const primaryResult = await probe(first.value[1], 0);
  if (primaryResult !== null && primaryResult !== undefined) {
    return primaryResult;
  }

  const remaining = candidates.length - 1;
  if (remaining === 0) {
    return null;
  }

  const safeConcurrency = Number.isFinite(options.concurrency)
    ? Math.floor(options.concurrency)
    : 1;
  const limit = Math.max(1, Math.min(safeConcurrency, remaining));

  let nextIndex = 1;
  let bestIndex = candidates.length;
  let bestResult: R | null = null;
  let fatalErrorIndex = candidates.length;
  let fatalError: unknown = null;

  const worker = async (): Promise<void> => {
    while (nextIndex < bestIndex && nextIndex < fatalErrorIndex) {
      const next = iterator.next();
      if (next.done) {
        break;
      }
      const [current, candidate] = next.value;
      nextIndex = current + 1;

      try {
        const result = await probe(candidate, current);
        if (result === null || result === undefined) {
          continue;
        }

        if (current >= bestIndex || current >= fatalErrorIndex) {
          safeDiscard(options.onDiscard, result);
          continue;
        }

        if (bestResult !== null) {
          safeDiscard(options.onDiscard, bestResult);
        }
        bestIndex = current;
        bestResult = result;
      } catch (error) {
        if (current < fatalErrorIndex) {
          fatalErrorIndex = current;
          fatalError = error;
          if (bestResult !== null && fatalErrorIndex < bestIndex) {
            const previous = bestResult;
            bestResult = null;
            safeDiscard(options.onDiscard, previous);
          }
        }
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));

  if (fatalErrorIndex < bestIndex) {
    if (bestResult !== null) {
      safeDiscard(options.onDiscard, bestResult);
    }
    throw fatalError;
  }

  return bestResult;
}
