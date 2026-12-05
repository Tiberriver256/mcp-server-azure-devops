# Release Troubleshooting Guide

This how-to runbook is for repository maintainers who operate the automated Release Please and npm publishing workflow. It reflects the current workflow configuration in `.github/workflows/release-please.yml`.

## Understanding the Release Process

The repository uses [Release Please](https://github.com/googleapis/release-please) and npm Trusted Publishers via OpenID Connect (OIDC) to automate versioning and publishing:

1. Push Conventional Commits to `main` (Release Please ignores changes under `.agents/**` and `skills-lock.json`).
2. Wait for Release Please to open or update a release pull request using `RELEASE_PAT` or fallback `GITHUB_TOKEN`.
3. Merge the release pull request to update version files, create the GitHub release tag, and publish to npm.

Merging updates `CHANGELOG.md`, `package.json`, and `.github/release-please-manifest.json`, creates a tag such as `mcp-server-azure-devops-v0.2.1`, and publishes with npm provenance.

## Troubleshooting Common Issues

### Failed npm Publish

- **Symptom**: A GitHub release and tag exist (for example `mcp-server-azure-devops-v0.2.1`), but the package version is missing on npm.
- **Cause**: The `npm publish --provenance --access public` step failed due to an OIDC authentication error, npm outage, or workflow permission issue.
- **Verify**: Check whether the version exists on the npm registry:

```bash
npm view @tiberriver256/mcp-server-azure-devops@0.2.1
npm view @tiberriver256/mcp-server-azure-devops version
```

- **Fix**: Follow [Re-publish an Existing Release](#re-publish-an-existing-release) to trigger the `manual-publish` job for that exact tag.

### Release Already Exists and Release Please Skips Publish Steps

- **Symptom**: Re-running the workflow on `main` succeeds, but `release_created` stays false and npm publish steps skip.
- **Cause**: `.github/release-please-manifest.json` already matches the version in `package.json`, so Release Please treats that version as published.
- **Verify**: Compare the manifest version with `package.json` and the npm registry:

```bash
cat .github/release-please-manifest.json
npm view @tiberriver256/mcp-server-azure-devops version
```

- **Fix**: Use [Re-publish an Existing Release](#re-publish-an-existing-release) if the tag is missing on npm, or use [Force a New Release](#force-a-new-release) to publish a new version.

### Release Pull Request Workflows Require Manual Approval

- **Symptom**: Release Please opens a release pull request, but GitHub Actions Continuous Integration (CI) workflows do not start automatically.
- **Cause**: `RELEASE_PAT` is missing or lacks push permissions, so the workflow fell back to `GITHUB_TOKEN` and logged a warning.
- **Verify**: Inspect the **Select Release Please token** step logs in the latest `Release Please` workflow run:

```bash
gh run list --workflow=release-please.yml --limit 5
gh run view <RUN_ID> --log | grep -i -A 10 "Select Release Please token"
```

- **Fix**: Refresh `RELEASE_PAT` with repository push permissions or close and reopen the release pull request to trigger CI.

## Recovery Procedures

### Re-publish an Existing Release

Use this procedure when a release tag already exists on GitHub. The `manual-publish` job checks out that tag and publishes it without creating a release or editing version files.

1. Open the [Release Please workflow](https://github.com/Tiberriver256/mcp-server-azure-devops/actions/workflows/release-please.yml) in GitHub Actions.
2. Select the **Run workflow** dropdown on the right side.
3. Enter the full git tag in the **tag** field, such as `mcp-server-azure-devops-v0.2.1`.
4. Select **Run workflow** to start the `manual-publish` job.

Find existing tag names on the [GitHub releases page](https://github.com/Tiberriver256/mcp-server-azure-devops/releases) or [GitHub tags page](https://github.com/Tiberriver256/mcp-server-azure-devops/tags).

```text
tag: mcp-server-azure-devops-v0.2.1
```

### Force a New Release

Use one of these two methods when you need to increment the version number and publish a brand-new release.

**Option 1: Trigger Release Please with an empty `Release-As` commit (Recommended)**

Bare `chore:` commits do not trigger a version bump under `.github/release-please-config.json`. Include a `Release-As: <version>` footer or use a releasing commit type (`fix:` or `feat:`).

1. Create an empty commit with a `Release-As` footer and push it to `main`:

```bash
git commit --allow-empty -m "chore: release 0.2.2" -m "Release-As: 0.2.2"
git push origin main
```

2. Wait for Release Please to open the new release pull request.
3. Merge the release pull request to tag and publish the new version.

**Option 2: Manual version bump and tag**

1. Bump the version in `package.json` (`0.2.1` to `0.2.2` for patch, `0.3.0` for minor, or `1.0.0` for major):

```bash
npm version patch --no-git-tag-version
```

2. Update `.github/release-please-manifest.json` and `CHANGELOG.md` to match the new version.
3. Commit and push the version bump to `main`:

```bash
git add package.json package-lock.json .github/release-please-manifest.json CHANGELOG.md
git commit -m "chore: release v0.2.2"
git push origin main
```

4. Create and push the matching git tag:

```bash
git tag mcp-server-azure-devops-v0.2.2
git push origin mcp-server-azure-devops-v0.2.2
```

5. Follow [Re-publish an Existing Release](#re-publish-an-existing-release) with tag `mcp-server-azure-devops-v0.2.2` to publish to npm.

## Post-Publish Verification

Confirm that the target version is live and installable from npm:

```bash
npm view @tiberriver256/mcp-server-azure-devops@0.2.1
npm view @tiberriver256/mcp-server-azure-devops version
npm view @tiberriver256/mcp-server-azure-devops@0.2.1 dist.tarball dist.integrity
```

## Additional Resources

- [Release Please Documentation](https://github.com/googleapis/release-please)
- [Conventional Commits Specification](https://www.conventionalcommits.org/)
- [npm Trusted Publishers and Provenance](https://docs.npmjs.com/generating-provenance-statements)
