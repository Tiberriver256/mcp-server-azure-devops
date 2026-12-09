# CI Workflow and Integration Secrets Setup

<!-- doc-meta: mode=how-to, audience=CONTRIB -->

Configure GitHub Actions Continuous Integration (CI) and live Azure DevOps integration tests using the steps below. Every job and secret requirement mirrors `.github/workflows/main.yml`.

## CI Workflow Architecture

Every pull request targeting `main` runs the workflow in `.github/workflows/main.yml` across five jobs:

| Job | Runs When | Node Version | Commands and Purpose |
| --- | --- | --- | --- |
| `changes` | Every pull request | Runner default | Uses `dorny/paths-filter` to detect code changes outside `**/*.md`, `.agents/**`, and `skills-lock.json`. |
| `docs` | Every pull request, including docs-only pull requests | `24` | Runs `npm ci` and `npm run docs:check`. |
| `test` | Pull requests with code changes | Matrix: `24`, `26` | Runs `npm audit --audit-level=moderate`, `npm run format:check`, `npm run lint`, `npm run build`, `npm run typecheck:tests`, `npm run test:coverage`, `npm run test:matrix`, and `npm run test:e2e:offline`. |
| `integration` | Non-fork, non-Dependabot pull requests with code changes after `test` passes | `24` | Runs `npm run build`, `npm run test:int`, and `npm run test:e2e` inside the `external-pr-check` environment. |
| `build` | Always (final gate) | Runner default | Fails unless `changes` and `docs` pass, plus `test` and `integration` when required. |

The `integration` job uses concurrency group `ado-integration-tests` with `cancel-in-progress: false` so parallel pull requests do not collide in the shared Azure DevOps test project. It sets `CI=true`, `AZURE_DEVOPS_AUTH_METHOD=pat`, and hardcoded `AZURE_DEVOPS_DEFAULT_REPOSITORY=eShopOnWeb`.

## GitHub Secrets Configuration

Configure these secrets on the `external-pr-check` GitHub environment (or at the repository level):

| Secret Name | Required | Example Value |
| --- | --- | --- |
| `AZURE_DEVOPS_ORG_URL` | Yes | `https://dev.azure.com/<YOUR_ORG>` |
| `AZURE_DEVOPS_PAT` | Yes | `<YOUR_PAT>` |
| `AZURE_DEVOPS_DEFAULT_PROJECT` | Optional | `<YOUR_PROJECT>` |

### Add Secrets in GitHub

1. Open your GitHub repository.
2. Select **Settings** > **Environments** > **external-pr-check** (or **Settings** > **Secrets and variables** > **Actions**).
3. Select **Add environment secret** (or **New repository secret**).
4. Add `AZURE_DEVOPS_ORG_URL` with your Azure DevOps organization URL.
5. Add `AZURE_DEVOPS_PAT` with your scoped Personal Access Token (PAT).
6. If your test organization uses a dedicated project name, add `AZURE_DEVOPS_DEFAULT_PROJECT`.

### Ensure the Default Test Repository Exists

The `integration` job passes `AZURE_DEVOPS_DEFAULT_REPOSITORY=eShopOnWeb` to `npm run test:int` and `npm run test:e2e`. Verify that a Git repository named `eShopOnWeb` exists inside `AZURE_DEVOPS_DEFAULT_PROJECT`, or update `.github/workflows/main.yml` to match your test repository name.

## Personal Access Token (PAT) Scopes

Create a dedicated Personal Access Token (PAT) for the `integration` job with these minimum scopes:

- **Code**: Read & Write
- **Work Items**: Read & Write
- **Build**: Read & Execute
- **Project and Team**: Read
- **Identity**: Read
- **User Profile**: Read
- **Wiki**: Read & Write

Select **Show all scopes** on the PAT form to find **Identity**, **User Profile**, and **Wiki**. If you add live Test Plans integration tests later, also grant **Test Management**: Read & Write.

## Security Practices

- Use a dedicated Azure DevOps organization or sandbox project for CI tests.
- Restrict the PAT to the minimum scopes listed above.
- Set a short expiration date on the PAT and rotate it before expiry.
- Require maintainer approval on the `external-pr-check` environment before secret-backed jobs run.

## Troubleshooting

### Integration Job Fails With HTTP 401 or 403

- **Symptom**: `npm run test:int` or `npm run test:e2e` fails with HTTP `401 Unauthorized` or `403 Forbidden`.
- **Cause**: `AZURE_DEVOPS_PAT` expired, lacks a required scope such as Wiki, or targets the wrong organization.
- **Verify**: Run a quick authenticated check locally against the same organization URL:

```bash
curl -s -o /dev/null -w "%{http_code}\n" -u ":<YOUR_PAT>" "https://dev.azure.com/<YOUR_ORG>/_apis/projects?api-version=7.1"
```

- **Fix**: Mint a new PAT with all scopes listed above and update `AZURE_DEVOPS_PAT` in the `external-pr-check` environment.

### Integration Job Fails to Find Repository `eShopOnWeb`

- **Symptom**: Repository or pull request integration tests fail with HTTP `404 Not Found` referencing `eShopOnWeb`.
- **Cause**: `.github/workflows/main.yml` sets `AZURE_DEVOPS_DEFAULT_REPOSITORY=eShopOnWeb`, which is missing in your target project.
- **Verify**: List repositories in the configured test project:

```bash
curl -s -u ":<YOUR_PAT>" "https://dev.azure.com/<YOUR_ORG>/<YOUR_PROJECT>/_apis/git/repositories?api-version=7.1"
```

- **Fix**: Create the `eShopOnWeb` repository in `AZURE_DEVOPS_DEFAULT_PROJECT` or update `AZURE_DEVOPS_DEFAULT_REPOSITORY` in `.github/workflows/main.yml`.

### Pull Request Blocked by the `docs` Job

- **Symptom**: The `build` gate fails with `CI failed (docs: failure)` even on a documentation-only pull request.
- **Cause**: A tool doc, configuration doc, relative link, heading depth, or prose rule failed `npm run docs:check`.
- **Verify**: Run the documentation integrity suite locally:

```bash
npm run docs:check
```

- **Fix**: Resolve every reported violation using [docs/standards/technical-writing-standards.md](standards/technical-writing-standards.md) and push the update.
