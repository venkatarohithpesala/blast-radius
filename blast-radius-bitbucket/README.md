# Blast Radius for Bitbucket

This is the Bitbucket half of Blast Radius. For what the product does and how to try it, start with the [main README](../README.md) and the [judge guide](../docs/judge-guide.md).

## What this app does

- **Runs a merge check** each time code is pushed to a pull request. It reads the pull request's OpenAPI files at the starting point and at the latest commit, and compares them operation by operation.
- **Asks the Jira app for a decision.** It sends the breaking changes to Jira over a signed connection, then turns Jira's answer into the check result. If Jira can't be reached, the check fails safely instead of passing.
- **Publishes a report** on the pull request (Bitbucket Code Insights): one row per breaking change, linked to the exact line in the file.
- **Tells Jira when a pull request is merged or declined**, so Jira can close the loop and warn any team that was skipped.
- **Settings page** (Workspace settings, then Blast Radius): paste the connection code from Jira and test the connection.

## Where things are

| Path | What it is |
|---|---|
| `manifest.yml` | The Forge modules, functions and permissions |
| `src/merge-check.js`, `src/analyse-pull-request.js` | The merge check and the comparison of the pull request's files |
| `src/contract/` | Comparing two versions of an OpenAPI file |
| `src/jira/`, `src/connection/` | The signed connection to the Jira app |
| `src/report/` | The pull request report |
| `src/bitbucket/` | Reading files and pull request data from Bitbucket |
| `src/frontend/`, `src/settings.js` | The settings page |
| `test/` | 141 automated tests |

## Commands

```
npm install
npm test             # all tests
npm run check        # lint, type check and tests
forge deploy         # deploy (development environment by default)
```
