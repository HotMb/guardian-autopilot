# Guardian Autopilot

Guardian is a local-first toolkit for inspecting repositories and testing bounded cleanup changes with explicit verification and human review.

## Capabilities

- Scan common image and video assets, calculate SHA-256 hashes, and report exact duplicates without modifying files.
- Build an asset inventory and resolve local references in JavaScript/TypeScript, CSS, HTML, Markdown, and public asset paths.
- Analyze JavaScript/TypeScript repositories, explain possible unused-file candidates, and produce read-only plans.
- Test selected cleanup candidates in an isolated local Git worktree. Required checks run before a successful experiment is kept for review.
- Analyze a GitHub checkout locally through GitHub CLI credentials; source files are not uploaded to Guardian.
- Expose read-only analysis through the MCP adapter and the optional Claude Code plugin.

## Requirements

- Node.js 20 or later
- npm
- Git for worktree-based cleanup and GitHub checkout analysis

## Quick start

```bash
git clone https://github.com/HotMb/guardian-autopilot.git
cd guardian-autopilot
npm ci
npm run build
npm test
```

Run the original asset scanner and read-only planners against a local project:

```bash
node dist/cli.js scan /path/to/project
node dist/cli.js references /path/to/project
node dist/cli.js plan /path/to/project
```

The scan command does not change the target project. The inventory command is the exception: it writes or updates `.guardian/index.json` to cache asset hashes.

## CleanCode CLI

Build the CleanCode workspace CLI:

```bash
npm run build:cli
node packages/cli/dist/index.js analyze /path/to/project --format=json
node packages/cli/dist/index.js plan /path/to/project --format=json
node packages/cli/dist/index.js report /path/to/project --format=html --output report.html
```

Plans are review-only. Guardian does not treat a missing import, a duplicate hash, or a passing test suite as proof that a file is unused. Local application of a deletion requires an engine-generated proof for a supported, explicitly declared closed-world project, per-run confirmation, and the other execution safeguards. If those conditions cannot be established, the deletion remains blocked.

### GitHub commit reports (hosted beta)

The optional GitHub App can analyze each pushed commit and attach a `CleanCode audit` report to its Checks tab. Hosted analysis uses an ephemeral snapshot, runs no repository scripts, and has bounded archive limits. It reports review candidates; it does not delete, commit, or merge project code. Configure the App and host using the [GitHub audit setup guide](docs/GITHUB_APP.md). Verify delivery and reports for each installation.

### Review a cleanup on GitHub Actions

The `Guardian cleanup review` workflow runs a **manually selected** candidate on a GitHub-hosted runner and uploads `cleanup.patch` and `report.json` when build, typecheck and tests succeed. If `create_pr` is explicitly selected, a separate job checks the same commit and protections again, then opens a draft pull request containing only the selected deletion. Guardian never merges it. The testing job has read-only permissions; only the separate publication job receives write permissions.

For this repository, open **Actions → Guardian cleanup review → Run workflow**, select a branch, and supply a reviewed repository-relative candidate and `guardian-checks.json`. Its preparation step runs `npm ci`, so review it and enable `allow_preparation` for the run. Other projects need their own tracked verification file; for example:

```json
{
  "build": {"command": "npm", "args": ["run", "build"]},
  "typecheck": {"command": "npm", "args": ["run", "typecheck"]},
  "test": {"command": "npm", "args": ["test"]}
}
```

Other repositories can call `.github/workflows/cleanup-experiment.yml` as a reusable workflow pinned to a full Guardian commit SHA. The caller must be manually dispatched. Its inputs include `candidate`, `checks`, and the optional booleans `allow_preparation` and `create_pr`. The caller needs `contents: write` and `pull-requests: write` for draft publication; artifact-only callers need `contents: read`. The repository must allow GitHub Actions to create pull requests in its Actions settings. GitHub may require a human to approve workflows triggered by a pull request created using the Actions token. The pull request is opened by the GitHub Actions bot and the commit is attributed to the user who started the run. Preparation commands require explicit approval for each run. The result is a review experiment, not proof that a file is unused. Review the patch and check external uses before applying it. Verification commands execute repository code on the GitHub runner; use this workflow only with commands you trust. The artifact may contain source code and is retained for seven days.

For example, add a workflow like this to another repository and replace `<GUARDIAN_COMMIT_SHA>` with the full SHA of the reviewed Guardian release:

```yaml
name: Review cleanup
on:
  workflow_dispatch:
    inputs:
      candidate:
        description: File to review
        type: string
        required: true
      create_pr:
        description: Open a draft pull request after successful checks
        type: boolean
        default: false
permissions:
  contents: write
  pull-requests: write
jobs:
  review:
    uses: HotMb/guardian-autopilot/.github/workflows/cleanup-experiment.yml@<GUARDIAN_COMMIT_SHA>
    with:
      candidate: ${{ inputs.candidate }}
      checks: guardian-checks.json
      create_pr: ${{ inputs.create_pr }}
```

Commit `guardian-checks.json` with the project's real verification commands before running this workflow. Add `allow_preparation: true` only after reviewing its preparation commands.

The conservative string-reference scan reads PHP and PHTML files for literal references such as WordPress enqueue and include paths. This does not parse PHP or prove framework behavior; dynamic paths and external plugins still require review. Common WordPress template-hierarchy files are protected from cleanup.

Before Guardian automatically selects candidates for a batch experiment, create a human-review checklist outside the project repository:

```bash
node packages/cli/dist/index.js review /path/to/project --path src/unused-module.ts --output /tmp/guardian-review.json
```

The plan may display blocked paths for transparency, but Guardian refuses to create a human-review checklist for paths protected by built-in or repository-defined safeguards (including tests and project configuration).

Inspect the project’s runtime, package, framework, CLI, plugin, and deployment entrypoints, and check for external consumers or runtime configuration that may load the candidate. Only then set `allEntrypointsReviewed` and `noExternalUsageConfirmed` to `true` for that candidate in the JSON file. The checklist is tied to the current Git commit and candidate file hash; edits make it stale. Keep it outside the repository so the checkout stays clean.

Run a batch experiment only with the completed checklist and a verification file:

```bash
node packages/cli/dist/index.js experiment /path/to/project --from-plan --review-file /tmp/guardian-review.json --verification-file checks.json
```

These are human confirmations, not engine-verified proof. They only permit a reversible local experiment; they never authorize `apply`, push, or merge. Dynamic-loading hints and other automated safeguards still block automatic selection.

To evaluate a reviewed candidate safely, use `experiment` with an explicit verification file containing the target project's build, typecheck, and test commands:

```bash
node packages/cli/dist/index.js experiment /path/to/project --path src/unused-module.ts --verification-file checks.json
```

When acting on a previously reviewed commit, add `--expected-head <full-commit-sha>`. Guardian refuses the experiment if the repository is on another commit. For `--from-plan`, the review file supplies this binding.

If dependencies are not installed, a verification file may declare an optional preparation phase:

```json
{
  "prepare": [{"command": "npm", "args": ["ci"], "timeoutMs": 600000}],
  "build": {"command": "npm", "args": ["run", "build"]},
  "typecheck": {"command": "npm", "args": ["run", "typecheck"]},
  "test": {"command": "npm", "args": ["test"]}
}
```

Review every preparation command, then explicitly enable it with `--allow-preparation`. Guardian runs it in the disposable worktree, with no command shell and a maximum total timeout of ten minutes, before the configured checks. This is not an OS security sandbox: package lifecycle scripts and other project commands can use your account permissions, access the network, or affect files outside the worktree. Only enable setup for a project you trust. A successful review branch can contain only the requested deletions; any other tracked or untracked changes cause rollback. Ignored dependency/build output stays in the temporary worktree and is removed afterward.

An experiment requires a clean Git checkout and operates in a new local review branch. It never changes the source branch or pushes to GitHub. Build and test commands also run with your user permissions; inspect them before running an experiment on an unfamiliar project. Passing checks are useful evidence, not a guarantee that no external or untested use exists.

An experimental script can select one candidate with a fresh closed-world proof for a supported private Node application. It requires a clean checkout, a full commit SHA, an explicitly declared list of every runtime and verification entrypoint, and a tracked `guardian-checks.json`. The supported verification configuration is deliberately narrow: `requireAll: true`, and each of `build`, `typecheck`, and `test` runs `node` with exactly one declared entrypoint and no other arguments. Preparation, npm scripts, workflows, and other unmodeled configuration block the proof. The output directory must already exist outside the target checkout.

```bash
node scripts/github-cleanup-experiment.mjs --target /path/to/project --select-proven --checks guardian-checks.json --head <full-commit-sha> --output /path/to/output
```

This is a local review experiment, not an automatic GitHub workflow. Verify that the declared entrypoints include tests and all runtime uses, inspect the patch and external consumers, and run trusted checks before applying any change. Proof is recomputed before output, but the checkout can still change concurrently afterward; bind any later action to the reviewed commit and revalidate. Verification commands execute with your user permissions.

The separate `guardian cleanup` command accepts explicitly named tracked files and previews a worktree diff by default. Its `--apply` option is required to apply a verified diff to the source repository.

## Safety and privacy

- The GitHub App downloads and analyzes an ephemeral repository snapshot. The separate GitHub Actions experiment executes explicitly configured checks on a hosted runner and publishes a review artifact; with explicit per-run approval it can also open a draft pull request. Neither path merges changes.
- Cleanup paths must be tracked regular files in a clean repository. Built-in and repository-configured protected paths are refused at the execution boundary.
- Cleanup experiments are bounded, isolated, verified, and rolled back on failure.
- The MCP adapter is read-only. Destructive operations are not exposed through MCP.
- The optional hosted billing service is test-mode only; real payments and customer fulfillment are not enabled.

Read the [security and launch checklist](docs/SECURITY.md) before connecting services or deploying publicly.

## Repository configuration

An optional `.guardian/config.json` can define `protectedPaths` and `ignoredPaths` relative to the project root. Protected files remain visible in plans but are ineligible for cleanup; ignored paths are excluded from the manifest. Invalid or unsafe configuration blocks planning and execution.

```json
{
  "version": 1,
  "protectedPaths": ["migrations", "src/secrets"],
  "ignoredPaths": ["fixtures"]
}
```

## Development

```bash
npm run build
npm test
npm run verify:package
```

The test suite covers the root CLI and the shared, license, core, and CLI packages. CI runs the project tests on supported Node.js versions. Package publication is a separate, owner-controlled release action.

## Project status

Guardian is in beta. The optional GitHub App can produce read-only reports for supported push deliveries; the manually dispatched cleanup workflow can propose one selected deletion as a draft pull request after its checks pass. Draft publication still requires repository permissions and end-to-end validation on the installation. Automatic candidate selection and pull requests on every commit, scheduled scans, a customer dashboard, and live Stripe billing are not implemented. The free deployment configuration is for testing and does not provide production availability or DDoS protection.

## Documentation

- [Security and launch checklist](docs/SECURITY.md)
- [Development backlog](docs/BACKLOG.md)
- [Deployment guide](docs/DEPLOYMENT.md)
- [Free beta deployment](docs/FREE-BETA-DEPLOYMENT.md)
- [Production deployment requirements](docs/PRODUCTION-DEPLOYMENT.md)
- [Test billing setup](docs/BILLING.md)
- [GitHub App setup](docs/GITHUB_APP.md)
- [Telemetry and retention](docs/TELEMETRY.md)
- [Release process](docs/RELEASING.md)

The optional [Claude Code integration](integrations/claude-plugin/README.md) provides a debounced, read-only audit hook.
