# Blast Radius for Jira

This is the Jira half of Blast Radius. For what the product does and how to try it, start with the [main README](../README.md) and the [judge guide](../docs/judge-guide.md).

## What this app does

- **Receives checks from Bitbucket** through a web trigger. Each message is signed, and anything unsigned, old or malformed is rejected.
- **Decides the result.** It matches the breaking changes against the team registry and says whether the pull request is blocked or can pass.
- **Creates and links work items**, one per affected team plus one for the API owner, and assigns them to the team owners.
- **Shows the Acknowledge panel** on those work items. Only a team's registered owner can acknowledge.
- **Shows the dashboard** (Apps, then Blast Radius): blocked pull requests, waiting teams, a dependency map and an activity log.
- **Admin pages** (Settings, then Apps, then Blast Radius): Try it, the team registry, and the connection to Bitbucket.
- **Sends reminders** once a day, at most three per change.
- **Powers the Rovo agent and the MCP tools.** Five read-only actions are shared by both. A sixth, acknowledge, is for the Rovo agent only, so coding agents can never sign off for a team.

## Where things are

| Path | What it is |
|---|---|
| `manifest.yml` | The Forge modules, functions and permissions |
| `src/webtrigger/`, `src/checks/` | Receiving and processing checks from Bitbucket |
| `src/contract/` | Comparing two versions of an OpenAPI file |
| `src/domain/` | The rules: registry, impact, verdict, pull request records |
| `src/work-items/`, `src/jira/` | Creating, updating and finding Jira work items |
| `src/panel/`, `src/dashboard/`, `src/registry-admin/`, `src/demo/` | Server code for the panel, dashboard, registry page and Try it |
| `src/frontend/` | The screens (Forge UI Kit) |
| `src/reminders/` | The daily reminders |
| `src/rovo/`, `prompts/`, `skills/` | The Rovo actions, the agent's instructions and the skill for coding agents |
| `test/` | 269 automated tests |

## Commands

```
npm install
npm test             # all tests
npm run check        # lint, type check and tests
forge deploy         # deploy (development environment by default)
```
