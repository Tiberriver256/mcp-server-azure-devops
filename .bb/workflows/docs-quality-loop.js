export const meta = {
  name: "docs-quality-loop",
  description:
    "Run 3 fresh-eyes reviewers across a 20-item rubric and iterate remediation until all 3 score 10/10",
  phases: [
    {
      title: "Review Round 1",
      detail: "Three fresh-eyes reviewers grade all 20 rubric items",
    },
    {
      title: "Remediate Round 1",
      detail: "Fix all cited defects and verify with docs:check and tests",
    },
    {
      title: "Review Round 2",
      detail: "Three fresh-eyes reviewers re-grade all 20 rubric items",
    },
    {
      title: "Remediate Round 2",
      detail: "Fix remaining defects and verify with docs:check and tests",
    },
    {
      title: "Review Round 3",
      detail: "Three fresh-eyes reviewers re-grade all 20 rubric items",
    },
    {
      title: "Remediate Round 3",
      detail: "Fix final defects and verify with docs:check and tests",
    },
    {
      title: "Review Round 4",
      detail: "Final fresh-eyes verification across all 20 rubric items",
    },
  ],
};

const maxRounds =
  args &&
  typeof args.maxRounds === "number" &&
  args.maxRounds >= 1 &&
  args.maxRounds <= 4
    ? args.maxRounds
    : 4;

const reviewSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "reviewer",
    "docsCheckPassed",
    "overallScore",
    "allItemsPerfect",
    "vetoTriggered",
    "scores",
    "defects",
  ],
  properties: {
    reviewer: { type: "string" },
    docsCheckPassed: { type: "boolean" },
    overallScore: { type: "number", minimum: 0, maximum: 10 },
    allItemsPerfect: { type: "boolean" },
    vetoTriggered: { type: "boolean" },
    scores: {
      type: "array",
      minItems: 20,
      maxItems: 20,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item", "name", "score", "evidence"],
        properties: {
          item: { type: "integer", minimum: 1, maximum: 20 },
          name: { type: "string" },
          score: { type: "number", minimum: 0, maximum: 10 },
          evidence: { type: "string" },
        },
      },
    },
    defects: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item", "severity", "file", "detail", "suggestedFix"],
        properties: {
          item: { type: "integer", minimum: 1, maximum: 20 },
          severity: { enum: ["veto", "high", "medium", "low"] },
          file: { type: "string" },
          detail: { type: "string" },
          suggestedFix: { type: "string" },
        },
      },
    },
  },
};

const remediationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["fixedCount", "docsCheckPassed", "summary", "modifiedFiles"],
  properties: {
    fixedCount: { type: "integer", minimum: 0 },
    docsCheckPassed: { type: "boolean" },
    summary: { type: "string" },
    modifiedFiles: {
      type: "array",
      items: { type: "string" },
    },
  },
};

const reviewers = [
  {
    id: "reviewer-1-end-user",
    title: "Reviewer 1 (MCP End User: Cloud and On-Prem)",
    focus:
      "Evaluate as a fresh-eyes MCP End User setting up Claude Desktop, Cursor, or VS Code against both Azure DevOps Services and on-premises Azure DevOps Server 2019/2020/2022. Verify README.md, .env.example, docs/authentication.md, docs/configuration.md, docs/examples/*, and docs/tools/* against live src/ schemas and fixtures.",
  },
  {
    id: "reviewer-2-ops-security",
    title: "Reviewer 2 (Platform and Security Operator)",
    focus:
      "Evaluate as a fresh-eyes DevOps/Security Operator deploying Streamable HTTP, Docker, TLS reverse proxies (--trusted-proxies), entra-obo, /healthz, /readyz, and /webhooks/ado. Verify docs/deployment/http-and-docker.md, docs/configuration.md, docs/authentication.md, Dockerfile, src/transport/http.ts, src/transport/http-security.ts, and src/shared/auth/entra-obo.ts.",
  },
  {
    id: "reviewer-3-contrib-agent",
    title: "Reviewer 3 (Contributor and AI Agent Auditor)",
    focus:
      "Evaluate as a fresh-eyes TypeScript Contributor and AI Agent Auditor. Verify CONTRIBUTING.md, docs/testing/README.md, docs/ci-setup.md, docs/release-troubleshooting.md, ROADMAP.md, AGENTS.md, llms.txt, .github/copilot-instructions.md, .github/pull_request_template.md, .github/workflows/main.yml, tests/docs/docs-integrity.spec.ts, and docs/standards/technical-writing-standards.md.",
  },
];

function buildReviewerPrompt(reviewer, round) {
  return [
    `You are ${reviewer.title} on Review Round ${round}.`,
    "You MUST operate strictly READ-ONLY. Do NOT modify any file in the repository.",
    "",
    "Primary lens:",
    reviewer.focus,
    "",
    "Mandatory audit steps:",
    "1. Read docs/standards/technical-writing-standards.md to get the exact 100 rules and the 20-item rubric.",
    "2. Run `npm run docs:check` and inspect its actual pass/fail output.",
    "3. Independently inspect the documentation files and cross-check claims directly against src/, package.json, Dockerfile, .env.example, and .github/workflows/main.yml.",
    "4. Grade ALL 20 rubric items (1 through 20) strictly and honestly on the 0 to 10 scale defined in docs/standards/technical-writing-standards.md.",
    "5. Do NOT inflate scores. Give a 10 ONLY when you verified zero defects for that item. If any defect exists, score below 10 and record an exact file path, line or section, concrete defect detail, and concrete suggestedFix in `defects`.",
    "6. Check hard-fail veto gates: any factual contradiction with src/ (Items 6-10 < 10), any unsafe credential or wrong security default (Item 16 < 10), or failing/missing docs CI checks (Item 20 < 10) MUST set `vetoTriggered: true`.",
    "7. Return your structured JSON via bb_workflow_result with `overallScore` equal to the arithmetic mean of the 20 item scores and `allItemsPerfect` true ONLY when all 20 items equal 10 and `defects` is empty.",
  ].join("\n");
}

function buildRemediationPrompt(round, reviewResults) {
  const defectLines = [];
  for (const r of reviewResults) {
    if (!r) {
      continue;
    }
    const lowItems = (r.scores || []).filter((s) => s.score < 10);
    defectLines.push(
      `### ${r.reviewer} (overall ${r.overallScore}/10, veto=${r.vetoTriggered}, low items=${lowItems.length})`,
    );
    for (const s of lowItems) {
      defectLines.push(`- Item ${s.item} (${s.name}): ${s.score}/10 | ${s.evidence}`);
    }
    for (const d of r.defects || []) {
      defectLines.push(
        `- [${d.severity}] Item ${d.item} in ${d.file}: ${d.detail} -> Fix: ${d.suggestedFix}`,
      );
    }
  }

  return [
    `You are the Documentation Remediation Engineer for Round ${round}.`,
    "Fix EVERY valid defect reported by the three fresh-eyes reviewers below while obeying every single rule in docs/standards/technical-writing-standards.md.",
    "",
    "Strict rules for all edits:",
    "- Verify every claim directly against src/, package.json, Dockerfile, and .github/workflows/main.yml before editing.",
    "- Obey ASD-STE100: active voice, imperative steps (<= 20 words per sentence in numbered lists), short clear sentences, zero em dashes, zero spaced en dashes, zero semicolons in prose (including tables), zero banned filler words, max H3 depth, language tags on all fences, relative links only, README.md <= 250 lines, every managed doc <= 45,000 chars.",
    "- Preserve the `| skill-creator |` table row in .github/copilot-instructions.md.",
    "- If any reviewer defect points to a real gap in tests/docs/docs-integrity.spec.ts or docs/standards/technical-writing-standards.md, strengthen the checker or standard as well.",
    "- After making all fixes, run `npm run docs:check`, `npm run format:check`, `npm run lint`, `npm run typecheck`, and `npm test` (fix any failure before finishing).",
    "",
    "Defects reported in Round " + round + ":",
    defectLines.join("\n"),
    "",
    "Return your structured summary via bb_workflow_result.",
  ].join("\n");
}

function isPerfectReview(r) {
  if (!r || !r.docsCheckPassed || r.vetoTriggered) {
    return false;
  }
  if (!Array.isArray(r.scores) || r.scores.length !== 20) {
    return false;
  }
  if (Array.isArray(r.defects) && r.defects.length > 0) {
    return false;
  }
  return r.scores.every((s) => s.score === 10);
}

const history = [];
let converged = false;
let finalRound = 0;

for (let round = 1; round <= maxRounds; round += 1) {
  finalRound = round;
  const reviewPhase = `Review Round ${round}`;
  phase(reviewPhase);

  const reviews = await parallel(
    reviewers.map((reviewer) => () =>
      agent(buildReviewerPrompt(reviewer, round), {
        label: `${reviewer.id}:r${round}`,
        phase: reviewPhase,
        schema: reviewSchema,
      }),
    ),
  );

  const validReviews = reviews.filter(Boolean);
  const allThreePerfect =
    validReviews.length === reviewers.length &&
    validReviews.every(isPerfectReview);

  const roundSummary = {
    round,
    allThreePerfect,
    reviewers: validReviews.map((r) => ({
      reviewer: r.reviewer,
      overallScore: r.overallScore,
      docsCheckPassed: r.docsCheckPassed,
      vetoTriggered: r.vetoTriggered,
      defectCount: (r.defects || []).length,
      minItemScore: Math.min(...(r.scores || []).map((s) => s.score)),
    })),
  };
  history.push(roundSummary);
  log(`Round ${round} summary: ${JSON.stringify(roundSummary)}`);

  if (allThreePerfect) {
    converged = true;
    log(`Converged to 10/10 across all 20 items from all 3 reviewers on round ${round}`);
    break;
  }

  if (round < maxRounds) {
    const remPhase = `Remediate Round ${round}`;
    phase(remPhase);
    const fix = await agent(buildRemediationPrompt(round, validReviews), {
      label: `remediate:r${round}`,
      phase: remPhase,
      schema: remediationSchema,
    });
    history[history.length - 1].remediation = fix;
    log(`Round ${round} remediation: ${JSON.stringify(fix)}`);
  }
}

return {
  converged,
  finalRound,
  history,
};
