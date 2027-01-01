# Azure DevOps MCP Server Tools Reference

<!-- doc-meta: mode=reference, audience=USER, AGENT-MCP -->

The Model Context Protocol (MCP) server `mcp-server-azure-devops` registers **106 tools** across **13 toolsets** (**69 read-only** and **37 write**), plus `ado://` resources and events.

Enable `--read-only` or `AZURE_DEVOPS_READ_ONLY=true` to expose only the 69 read-only tools. Read-only mode blocks `get_work_item_attachment` because that tool writes downloaded files to the local filesystem.

Prompt-injection Spotlighting stays enabled by default (`AZURE_DEVOPS_SPOTLIGHTING=true`) and wraps every `tools/call` text response in per-call 128-bit hexadecimal nonce delimiters. Tools that declare an MCP 2025-06-18 `outputSchema` also return a raw JSON object in `structuredContent` alongside the spotlighted text block. See [Prompt-Injection Spotlighting Format](../configuration.md#prompt-injection-spotlighting-format) for the exact wrapper format, `structuredContent` boundary, and opt-out flag.

## Toolset Navigation

| Toolset | Reference Guide | Tool Count | Access Split | Scope |
| --- | --- | --- | --- | --- |
| `users` | [Users](./user-tools.md) | 1 | 1 read-only | Authenticated user profile on Azure DevOps Services |
| `organizations` | [Organizations](./organizations.md) | 1 | 1 read-only | Accessible organizations on Azure DevOps Services |
| `projects` | [Projects](./projects.md) | 4 | 4 read-only | Projects, process metadata, and teams |
| `repositories` | [Repositories](./repositories.md) | 11 | 9 read-only, 2 write | Git repositories, files, trees, branches, and commits |
| `work-items` | [Work Items](./work-items.md) | 19 | 9 read-only, 10 write | Work items, types, form layouts, saved queries, links, pull request links, comments, revisions, batches, and attachments |
| `search` | [Search](./search.md) | 4 | 4 read-only | Code, commit, wiki, and work item search |
| `pull-requests` | [Pull Requests](./pull-requests.md) | 15 | 7 read-only, 8 write | Pull requests, commit lookups, comments, reviews, votes, checks, and merges |
| `pipelines` | [Pipelines](./pipelines.md) | 16 | 12 read-only, 4 write | Pipelines, creation, renaming, revisions, runs, build changes, approvals, artifacts, timelines, logs, tests, and retries |
| `wikis` | [Wikis](./wiki.md) | 6 | 3 read-only, 3 write | Project wikis, code wikis, and wiki pages |
| `test-plans` | [Test Plans](./test-plans.md) | 11 | 5 read-only, 6 write | Test plans, suites, test cases, and test step updates |
| `work` | [Work and Sprints](./work.md) | 13 | 9 read-only, 4 write | Iterations, team sprints, backlogs, capacity, and sprint planning |
| `analytics` | [Analytics](./analytics.md) | 3 | 3 read-only | Open Data Protocol (OData) v4 schema, queries, and metrics |
| `events` | [Events](./events.md) | 2 | 2 read-only | Event type catalog and bounded cursor polling |

Additional reference guides in this directory:

- [Core Navigation Tools](./core-navigation.md) walks through top-down discovery across organizations, projects, repositories, and pull requests.
- [Resource URIs](./resources.md) documents all ten `ado://` resource templates, subscriptions, and event feeds.

## Tools by Toolset

### User Tools (`users`)

- [`get_me`](./user-tools.md#get_me) (`read-only`, Services only): Get details of the authenticated user (`id`, `displayName`, `email`).

### Organization Tools (`organizations`)

- [`list_organizations`](./organizations.md#list_organizations) (`read-only`, Services only): List all Azure DevOps Services organizations accessible to the active credentials.

### Project Tools (`projects`)

- [`list_projects`](./projects.md#list_projects) (`read-only`): List all projects in an organization or collection.
- [`get_project`](./projects.md#get_project) (`read-only`): Get core metadata for a specific project (use `get_project_details` for process, work item types, and teams).
- [`get_project_details`](./projects.md#get_project_details) (`read-only`): Get comprehensive project details including process, work item types, fields, and teams.
- [`list_teams`](./projects.md#list_teams) (`read-only`): List teams in a project or across all projects in the organization or collection.

### Repository Tools (`repositories`)

- [`get_repository`](./repositories.md#get_repository) (`read-only`): Get core metadata for a specific repository (use `get_repository_details` for branch statistics and refs).
- [`get_repository_details`](./repositories.md#get_repository_details) (`read-only`): Get detailed repository metadata including branch statistics and refs.
- [`list_repositories`](./repositories.md#list_repositories) (`read-only`): List repositories in a project.
- [`get_file_content`](./repositories.md#get_file_content) (`read-only`): Get content of a file or directory from a repository.
- [`get_all_repositories_tree`](./repositories.md#get_all_repositories_tree) (`read-only`): Display a hierarchical file tree across multiple repositories on their default branches.
- [`get_repository_tree`](./repositories.md#get_repository_tree) (`read-only`): Display a hierarchical file tree for one repository from an optional starting path.
- [`create_branch`](./repositories.md#create_branch) (`write`): Create a new branch from an existing branch.
- [`create_commit`](./repositories.md#create_commit) (`write`): Commit file additions, edits, or deletions using search/replace entries or unified diffs.
- [`list_commits`](./repositories.md#list_commits) (`read-only`): List recent commits on a branch with optional file-level diff content (`includeDiffs`).
- [`list_branches`](./repositories.md#list_branches) (`read-only`): List branches in a Git repository with optional filters, statuses, pagination, and ahead/behind statistics.
- [`list_my_branches`](./repositories.md#list_my_branches) (`read-only`): List branches created by the authenticated caller in one repository or across bounded project repositories.

### Work Item Tools (`work-items`)

- [`list_work_items`](./work-items.md#list_work_items) (`read-only`): List work items in a project using Work Item Query Language (WIQL) or a saved query.
- [`list_my_work_items`](./work-items.md#list_my_work_items) (`read-only`): List work items assigned to, created by, or recently accessed by the authenticated caller.
- [`get_work_item`](./work-items.md#get_work_item) (`read-only`): Retrieve details of a specific work item by ID with form-aware field projection.
- [`get_work_item_type`](./work-items.md#get_work_item_type) (`read-only`): Get form layout and field metadata (visible, required, and hidden fields) for a work item type.
- [`create_work_item`](./work-items.md#create_work_item) (`write`): Create a new work item.
- [`update_work_item`](./work-items.md#update_work_item) (`write`): Update fields, state, or tags on an existing work item.
- [`manage_work_item_link`](./work-items.md#manage_work_item_link) (`write`): Add, remove, or update relationship links between work items.
- [`get_work_item_comments`](./work-items.md#get_work_item_comments) (`read-only`): Get comments and discussion history for a work item.
- [`add_work_item_comment`](./work-items.md#add_work_item_comment) (`write`): Add a Markdown or HTML comment to a work item.
- [`get_work_item_revisions`](./work-items.md#get_work_item_revisions) (`read-only`): Get revision history for a work item or fetch a specific revision number.
- [`create_work_item_attachment`](./work-items.md#create_work_item_attachment) (`write`): Upload a local file and attach it to a work item (disabled on HTTP transport).
- [`get_work_item_attachment`](./work-items.md#get_work_item_attachment) (`write`): Download a work item attachment to local disk (disabled on HTTP transport and in `--read-only` mode).
- [`delete_work_item_attachment`](./work-items.md#delete_work_item_attachment) (`write`): Remove an attachment link from a work item.
- [`get_work_items_batch`](./work-items.md#get_work_items_batch) (`read-only`): Get up to 200 work items by ID in one request and report missing IDs.
- [`list_work_items_for_artifact`](./work-items.md#list_work_items_for_artifact) (`read-only`): Find work items linked to pull requests, commits, branches, or `vstfs:///` artifact URIs.
- [`get_saved_query`](./work-items.md#get_saved_query) (`read-only`): Get a saved query or folder, list root query folders, and optionally run the query.
- [`update_work_items_batch`](./work-items.md#update_work_items_batch) (`write`): Update up to 50 work items in one call with per-item results.
- [`update_work_item_comment`](./work-items.md#update_work_item_comment) (`write`): Edit the text of an existing work item comment.
- [`link_work_item_to_pr`](./work-items.md#link_work_item_to_pr) (`write`): Add or remove a link between a work item and a pull request.

### Search Tools (`search`)

- [`search_code`](./search.md#search_code) (`read-only`): Search for code across repositories in a project.
- [`search_commits`](./search.md#search_commits) (`read-only`): Search Git commit messages across projects and repositories with optional branch, author, and date filters.
- [`search_wiki`](./search.md#search_wiki) (`read-only`): Search for content across wiki pages in a project.
- [`search_work_items`](./search.md#search_work_items) (`read-only`): Search for work items across projects.

### Pull Request Tools (`pull-requests`)

- [`create_pull_request`](./pull-requests.md#create_pull_request) (`write`): Create a pull request with reviewers, linked work items, and optional tags.
- [`get_pull_request`](./pull-requests.md#get_pull_request) (`read-only`): Get a pull request by ID without requiring a repository ID.
- [`list_pull_requests`](./pull-requests.md#list_pull_requests) (`read-only`): List pull requests in a repository with optional status and branch filters.
- [`list_my_pull_requests`](./pull-requests.md#list_my_pull_requests) (`read-only`): List pull requests authored by or assigned for review to the authenticated caller.
- [`get_pull_request_comments`](./pull-requests.md#get_pull_request_comments) (`read-only`): Get comment threads from a pull request.
- [`add_pull_request_comment`](./pull-requests.md#add_pull_request_comment) (`write`): Add a comment or open a review thread on a pull request.
- [`update_pull_request`](./pull-requests.md#update_pull_request) (`write`): Update pull request metadata, status, draft state, reviewers, linked work items, and tags.
- [`get_pull_request_changes`](./pull-requests.md#get_pull_request_changes) (`read-only`): Get changed files, unified diffs, branch refs, and policy evaluations.
- [`get_pull_request_checks`](./pull-requests.md#get_pull_request_checks) (`read-only`): Summarize status checks, policy evaluations, and linked pipeline runs.
- [`update_pull_request_thread_status`](./pull-requests.md#update_pull_request_thread_status) (`write`): Update the status of a comment thread on a pull request.
- [`merge_pull_request`](./pull-requests.md#merge_pull_request) (`write`): Complete an active pull request or manage auto-complete settings.
- [`vote_pull_request`](./pull-requests.md#vote_pull_request) (`write`): Cast or reset a reviewer vote on a pull request.
- [`manage_pull_request_reviewers`](./pull-requests.md#manage_pull_request_reviewers) (`write`): List, add, update, or remove required and optional pull request reviewers.
- [`list_prs_by_commits`](./pull-requests.md#list_prs_by_commits) (`read-only`): Find pull requests associated with one or more commit SHAs in a repository.
- [`update_pull_request_comment`](./pull-requests.md#update_pull_request_comment) (`write`): Edit the markdown content of an existing pull request thread comment.

### Pipeline Tools (`pipelines`)

- [`list_pipelines`](./pipelines.md#list_pipelines) (`read-only`): List pipelines in a project.
- [`get_pipeline`](./pipelines.md#get_pipeline) (`read-only`): Get details of a specific pipeline by ID or name.
- [`list_pipeline_runs`](./pipelines.md#list_pipeline_runs) (`read-only`): List recent runs for a pipeline with optional filters.
- [`list_my_pipeline_runs`](./pipelines.md#list_my_pipeline_runs) (`read-only`): List recent pipeline runs requested for the authenticated caller across all pipelines in a project.
- [`list_my_pending_approvals`](./pipelines.md#list_my_pending_approvals) (`read-only`): List pipeline approvals assigned to the authenticated caller on Azure DevOps Services or Server 2020+.
- [`get_pipeline_run`](./pipelines.md#get_pipeline_run) (`read-only`): Get details and artifact summaries for a specific pipeline run.
- [`download_pipeline_artifact`](./pipelines.md#download_pipeline_artifact) (`read-only`): Download a text file from a pipeline run artifact.
- [`pipeline_timeline`](./pipelines.md#pipeline_timeline) (`read-only`): Retrieve stage and job timeline records for a pipeline run.
- [`get_pipeline_log`](./pipelines.md#get_pipeline_log) (`read-only`): Retrieve a pipeline log in plain text or JSON format.
- [`trigger_pipeline`](./pipelines.md#trigger_pipeline) (`write`): Trigger a pipeline run with optional parameters, stages, and variables.
- [`get_build_test_results`](./pipelines.md#get_build_test_results) (`read-only`): Retrieve test run summaries and failing test results with stack traces for a run.
- [`retry_pipeline_stage`](./pipelines.md#retry_pipeline_stage) (`write`): Retry, cancel, or run a stage in a pipeline run on Azure DevOps Services or Server 2020+.
- [`get_build_changes`](./pipelines.md#get_build_changes) (`read-only`): List commits or source changes associated with a build.
- [`list_pipeline_revisions`](./pipelines.md#list_pipeline_revisions) (`read-only`): List revision history for a pipeline or build definition.
- [`create_pipeline`](./pipelines.md#create_pipeline) (`write`): Create a new YAML pipeline on Azure DevOps Services or Server 2020+.
- [`rename_pipeline`](./pipelines.md#rename_pipeline) (`write`): Rename and move a pipeline or build definition with an optional revision comment.

### Wiki Tools (`wikis`)

- [`get_wikis`](./wiki.md#get_wikis) (`read-only`): List wikis in a project or organization.
- [`get_wiki_page`](./wiki.md#get_wiki_page) (`read-only`): Get the content of a wiki page.
- [`create_wiki`](./wiki.md#create_wiki) (`write`): Create a project wiki or code wiki.
- [`update_wiki_page`](./wiki.md#update_wiki_page) (`write`): Update the content of an existing wiki page.
- [`list_wiki_pages`](./wiki.md#list_wiki_pages) (`read-only`): List pages inside a wiki.
- [`create_wiki_page`](./wiki.md#create_wiki_page) (`write`): Create a new wiki page or update an existing page at the same path.

### Test Plans Tools (`test-plans`)

- [`list_test_plans`](./test-plans.md#list_test_plans) (`read-only`): List test plans in a project with optional filters and pagination.
- [`get_test_plan`](./test-plans.md#get_test_plan) (`read-only`): Get details of a test plan by ID including its root suite ID.
- [`create_test_plan`](./test-plans.md#create_test_plan) (`write`): Create a test plan in a project.
- [`list_test_suites`](./test-plans.md#list_test_suites) (`read-only`): List test suites in a test plan as a flat list or tree.
- [`get_test_suite`](./test-plans.md#get_test_suite) (`read-only`): Get details of a specific test suite by plan ID and suite ID.
- [`create_test_suite`](./test-plans.md#create_test_suite) (`write`): Create a static, requirement-based, or query-based test suite.
- [`list_suite_test_cases`](./test-plans.md#list_suite_test_cases) (`read-only`): List test cases linked to a test suite.
- [`add_test_cases_to_suite`](./test-plans.md#add_test_cases_to_suite) (`write`): Attach existing Test Case work items to a test suite.
- [`remove_test_cases_from_suite`](./test-plans.md#remove_test_cases_from_suite) (`write`): Detach test cases from a static test suite without deleting the work items.
- [`create_test_case`](./test-plans.md#create_test_case) (`write`): Create a Test Case work item with structured steps XML and optional suite attachment.
- [`update_test_case_steps`](./test-plans.md#update_test_case_steps) (`write`): Replace or append `Microsoft.VSTS.TCM.Steps` XML and optional fields on an existing Test Case work item.

### Work and Sprint Tools (`work`)

- [`list_iterations`](./work.md#list_iterations) (`read-only`): List project iteration classification nodes with both integer `id` and Universally Unique Identifier (UUID) `identifier`.
- [`list_team_iterations`](./work.md#list_team_iterations) (`read-only`): List sprint iterations configured for a team (`past`, `current`, or `future`).
- [`get_team_settings`](./work.md#get_team_settings) (`read-only`): Get team sprint, board, working days, and optional area path settings.
- [`get_iteration_work_items`](./work.md#get_iteration_work_items) (`read-only`): Get work item relations for a team iteration with optional batched detail hydration.
- [`list_backlogs`](./work.md#list_backlogs) (`read-only`): List the backlog levels configured for a team, with IDs, ranks, and allowed work item types.
- [`get_backlog_work_items`](./work.md#get_backlog_work_items) (`read-only`): Get one page of ordered work item references for a team backlog level with optional detail hydration.
- [`get_my_capacity`](./work.md#get_my_capacity) (`read-only`): Get the authenticated caller capacity for a team iteration, defaulting to the current iteration.
- [`get_team_capacity`](./work.md#get_team_capacity) (`read-only`): Get every team member capacity, capacity per activity, and team days off for an iteration.
- [`get_iteration_capacities`](./work.md#get_iteration_capacities) (`read-only`): Get capacity totals across all teams in a project for one iteration.
- [`reorder_backlog_work_items`](./work.md#reorder_backlog_work_items) (`write`): Move work items within a team backlog or a sprint backlog.
- [`update_team_capacity`](./work.md#update_team_capacity) (`write`): Replace activities and days off for a team member in a team iteration.
- [`create_iteration`](./work.md#create_iteration) (`write`): Create a project iteration with an optional parent path and optional dates.
- [`assign_iteration`](./work.md#assign_iteration) (`write`): Assign an existing project iteration to a team.

### Analytics Tools (`analytics`)

- [`get_analytics_schema`](./analytics.md#get_analytics_schema) (`read-only`): Inspect OData v4 `$metadata` entity sets, properties, `Custom_*` fields, and navigation properties.
- [`query_analytics`](./analytics.md#query_analytics) (`read-only`): Execute guarded OData v4 queries and `$apply` aggregations with `$batch` and same-origin `@odata.nextLink` paging.
- [`get_analytics_metrics`](./analytics.md#get_analytics_metrics) (`read-only`): Run curated metric presets (`pipeline_pass_rate`, `pipeline_duration_percentiles`, `flaky_tests`, `failed_tests`, `work_item_cycle_time`, `work_item_counts`).

### Events Tools (`events`)

- [`list_event_types`](./events.md#list_event_types) (`read-only`): List all five canonical Azure DevOps SEP-3415 event types and schemas.
- [`poll_events`](./events.md#poll_events) (`read-only`): Poll buffered Azure DevOps events using SEP-3415 cursor semantics.

## Tool Section Structure

Every tool reference section across all 13 toolset files follows one five-part layout:

1. Imperative summary with inline `- **Access**:` annotations and `- **Compatibility**:` bullets.
2. `**Parameters**` four-column table (`Parameter`, `Type`, `Required`, `Description`) listing defaults in the description.
3. `**Response**` section describing returned fields, with a concise JSON sample where helpful.
4. `**Error Cases**` section listing typed error classes, validation errors, or protocol error codes.
5. `**Example**` section with minimal JSON arguments ready to pass to `tools/call`.

For multi-tool navigation workflows, see [Common Use Cases in Core Navigation Tools](./core-navigation.md#common-use-cases).
