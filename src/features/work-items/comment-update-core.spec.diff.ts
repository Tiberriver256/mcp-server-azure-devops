import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  COMMENTS_API_VERSION_V3,
  COMMENTS_API_VERSION_V4,
  planCommentUpdate,
} from './comment-update-core.ts';
import type { CommentUpdatePlan } from './comment-update-core.ts';
import type { CommentTextFormat } from './types.ts';

type Outcome =
  | { readonly kind: 'error' }
  | { readonly kind: 'plan'; readonly plan: CommentUpdatePlan };

const ERR: Outcome = { kind: 'error' };

const RESOURCE_VERSIONS: ReadonlyArray<number | string | undefined> = [
  undefined,
  0,
  1,
  2,
  3,
  4,
  5,
  '3',
  '4',
  'x',
  Number.NaN,
  '',
  Number.POSITIVE_INFINITY,
  2.5,
  3.5,
];
const FORMATS: ReadonlyArray<CommentTextFormat | undefined> = [
  undefined,
  'html',
  'markdown',
];

/**
 * Decision-table oracle. It resolves the effective version first, then reads
 * one row of an explicit table, with no shared logic with the implementation.
 */
function oracleEffectiveVersion(
  raw: number | string | undefined,
): 'unusable' | 'lt3' | 'v3' | 'v4plus' {
  if (raw === undefined) {
    return 'lt3';
  }
  if (typeof raw === 'string') {
    if (raw.trim() === '') {
      return 'lt3';
    }
    if (!/^-?\d+(\.\d+)?$/.test(raw)) {
      return 'unusable';
    }
    return oracleEffectiveVersion(Number.parseFloat(raw));
  }
  if (!Number.isFinite(raw)) {
    return 'unusable';
  }
  if (raw < 3) {
    return 'lt3';
  }
  return raw < 4 ? 'v3' : 'v4plus';
}

function oracle(
  raw: number | string | undefined,
  format: CommentTextFormat | undefined,
): Outcome {
  const band = oracleEffectiveVersion(raw);
  if (band === 'unusable' || band === 'lt3') {
    return ERR;
  }
  if (band === 'v3') {
    return format === 'markdown'
      ? ERR
      : { kind: 'plan', plan: { apiVersion: '7.0-preview.3' } };
  }
  return {
    kind: 'plan',
    plan:
      format === undefined
        ? { apiVersion: '7.1-preview.4' }
        : { apiVersion: '7.1-preview.4', queryParams: { format } },
  };
}

function actual(
  raw: number | string | undefined,
  format: CommentTextFormat | undefined,
): Outcome {
  try {
    return {
      kind: 'plan',
      plan: planCommentUpdate({ resourceVersion: raw }, format),
    };
  } catch {
    return ERR;
  }
}

function readFeatureConstant(name: string): string {
  const source = readFileSync(
    resolve('src/features/work-items/add-work-item-comment/feature.ts'),
    'utf8',
  );
  const match = new RegExp(`const ${name}\\s*=\\s*'([^']+)'`).exec(source);
  assert.ok(match?.[1], `constant ${name} not found in feature.ts`);
  return match[1];
}

void describe('comment-update-core differential tests', () => {
  void it('planCommentUpdate matches the decision-table oracle', () => {
    for (const raw of RESOURCE_VERSIONS) {
      for (const format of FORMATS) {
        assert.deepEqual(
          actual(raw, format),
          oracle(raw, format),
          `resourceVersion=${String(raw)} format=${String(format)}`,
        );
      }
    }
  });

  void it('planCommentUpdate rejects an undefined location for every format', () => {
    for (const format of FORMATS) {
      assert.throws(() => planCommentUpdate(undefined, format));
    }
  });

  void it('apiVersion strings equal those used by add-work-item-comment/feature.ts', () => {
    assert.equal(
      COMMENTS_API_VERSION_V4,
      readFeatureConstant('COMMENTS_API_VERSION_V4'),
    );
    assert.equal(
      COMMENTS_API_VERSION_V3,
      readFeatureConstant('COMMENTS_API_VERSION_V3'),
    );
    assert.equal(COMMENTS_API_VERSION_V4, '7.1-preview.4');
    assert.equal(COMMENTS_API_VERSION_V3, '7.0-preview.3');
  });
});
