---
name: api-contract-impact
description: Check which consumer teams a change to an OpenAPI contract would break, before editing it or opening a pull request, and draft migration notes for affected teams. Use whenever you are about to change an API path, method, parameter, request body or response schema.
allowed-tools: who-consumes impact-of-change check-contract-change draft-migration-note pending-acknowledgements
---

# API contract impact (Blast Radius)

Blast Radius knows which teams use which operations of each API, and tracks breaking changes
in pull requests until every affected team acknowledges them. Use it so a contract change
never surprises a consumer team in production.

## Before you edit an OpenAPI file

1. Work out which operations you will touch, as "METHOD /path" (for example
   `DELETE /refunds/{refundId}`).
2. Call `impact-of-change` with those operations. Tell the user which teams are affected,
   which operations they use, and any open pull requests that already touch them.
3. If teams are affected, prefer a non-breaking design: add new fields or operations instead of
   removing or renaming, keep new request fields optional, and do not narrow types or enums.

## After you edit an OpenAPI file

1. Call `check-contract-change` with the complete file text before your edit (`beforeSpec`) and
   after it (`afterSpec`). Pass both files exactly as they are: never shorten, summarise or
   reformat them, because a missing endpoint or schema hides the breaking changes inside it.
   If several APIs are registered, also pass `api`. (Before your edit = `git show HEAD:<file>`.)
2. Check `compared.operationsBefore` / `operationsAfter` against the operations really in the
   files. If the tool compared fewer, the text was shortened: call it again with the complete files.
3. Report every breaking change and every affected team it returns. If it returns
   `totalBreakingChanges: 0`, say the change is safe for registered consumers.
4. Never claim a change is safe without calling the tool.

## Other questions

- "Who uses this operation?" → `who-consumes` (`operation`, optional `api`).
- "Write a heads-up for team X" → `draft-migration-note` (`team`, optional `pullRequestId`).
  Keep the facts, operations and work item keys exactly as returned.
- "Who still has to sign off?" → `pending-acknowledgements` (optional `team`).

## Notes

- All tools are read-only. Teams acknowledge in the Blast Radius panel on their Jira migration
  work item; the pull request's Blast Radius merge check passes once all have acknowledged.
- If a tool returns `{ "error": ... }`, show the message and the suggested next step.
