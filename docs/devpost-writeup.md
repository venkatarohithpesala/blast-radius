# Blast Radius

**Tagline:** Know who your API change breaks before you merge, and get their sign-off in Jira.

**Category:** Apps for Software Teams
**Bonus:** Best app with Atlassian MCP (also eligible: Best Agents)

---

## Inspiration

In a company with many services, one team owns an API and several other teams call it. The owning team removes a field, or makes one required. The pull request looks harmless, the tests pass, and it merges. The teams that depended on that field find out in production.

The video tells it as a short story. On Friday, the Payments team removes the `currency` field from refunds, a field it thinks nobody uses. On Monday, Checkout can't refund customers and Ledger's books don't add up. Payments never knew who depended on that field, and nobody warned them.

The diff was never the hard part: tools can tell you a change is "breaking". The hard questions are **who** uses the part that changed, **whether they know**, and **whether they're ready**. Today the answer lives in someone's head, a stale wiki page or a Slack thread.

A 2023 study interviewed 17 developers, architects and managers in 11 companies about how they evolve microservice APIs ([Lercher et al., "Microservice API Evolution in Practice: A Study on Strategies and Challenges"](https://arxiv.org/abs/2311.08175)). Among the main challenges, they named **change impact analysis** and **ineffective communication of changes**, and the authors call for tools that automate impact analysis. That is exactly the gap Blast Radius fills.

The Codegeist theme is *build with context, ship with confidence*. For an API change, the context that matters is **who depends on you**. Blast Radius gives dev teams that context in the pull request, so they can ship with confidence.

## What it does

Blast Radius turns a breaking API change from a warning in CI into a **tracked agreement between teams**, inside Bitbucket and Jira.

1. **Spots the break.** When a pull request changes an OpenAPI file, Blast Radius compares it with the target branch. It finds removed operations and fields, new required inputs, and type changes.
2. **Finds who it affects.** A registry records which teams use which API operations. Blast Radius matches the changes against it, so a change that nobody uses doesn't block anyone.
3. **Creates the work.** Each affected team gets a Jira work item in its own space. The item says exactly what breaks for that team and links to a work item for the API owner.
4. **Holds the pull request.** The Bitbucket merge check fails until every affected team's owner clicks **Acknowledge** in Jira. Then it passes. If someone merges anyway, Blast Radius records it and warns the teams that were skipped.
5. **Follows up.** Once a day, it reminds owners who are still holding up a pull request, with a comment that mentions them on their work item. The rules keep it from spamming: at most one reminder a day and three per change, and none for merged or abandoned pull requests.
6. **Answers questions.** In Rovo, anyone can ask "who uses GET /refunds/{refundId}?" or "what do I need to acknowledge?", and team owners can acknowledge right there. Through MCP, coding agents can check a contract change *before* the pull request exists.

Teams and managers get a **dashboard**: blocked pull requests, which teams are still waiting, a dependency map of APIs and teams, and an activity log.

**For judges:** the **Try it** tab runs the whole story in Jira in about 5 minutes, with no Bitbucket. It isn't a canned demo. It runs the same check code as a real pull request, on a contract you can edit, and creates real Jira work items.

## Who it's for

Backend and platform engineers, tech leads and API owners in organisations where several teams share internal APIs, or where partners call their APIs.

- **API owners** learn who they're about to break while they can still change course.
- **Consumer teams** get a clear, specific work item in their own backlog instead of an outage.
- **Engineering managers** see which changes are waiting on which teams.

## How it's different

| Tool | What it does well | What it doesn't do |
|---|---|---|
| oasdiff, openapi-diff | Says whether an OpenAPI change is breaking | Doesn't know who uses it, creates no work, tracks no sign-off |
| Pact / PactFlow | Contract tests that consumers write and maintain | Every consumer team must write and run tests first. Nothing in Jira. |
| Apollo GraphOS schema checks | Usage-aware checks for GraphQL | GraphQL only, outside the Atlassian tools |
| Service catalogs (for example Backstage) | Record services and their owners | Don't act on a pull request, and don't track sign-off |

Blast Radius connects the three things these tools keep apart: **the diff, the people it affects, and their agreement**. It does it in the tools both teams already use. Consumer teams don't need to write tests or adopt a new tool; one registry entry per team is enough.

## How we built it

Everything runs on **Forge**: no outside servers, databases or paid services.

**Two Forge apps**, because Forge Bitbucket apps can't call Jira directly:

- **Bitbucket app** (`bitbucket:mergeCheck`, a `trigger` for merged and declined pull requests, and a workspace settings page)
  - Each time code is pushed to a pull request, it reads the pull request's OpenAPI files at the merge base and at the head, and compares them operation by operation.
  - It sends the result to the Jira app, then turns Jira's answer into the merge check result and a **Code Insights report**: one row per breaking change, linked to the line in the file.
  - When a pull request is merged or declined, it tells Jira, which closes the loop and warns any team that was skipped.
- **Jira app**
  - A web trigger receives each check. It matches the changes against the registry and decides the verdict.
  - Forge storage keeps the registry and a record of each pull request: its teams, their acknowledgements and its history.
  - It creates and links work items through the Jira REST API. It assigns them to the team owners.
  - A daily scheduled trigger sends the reminders.
  - Pages and panels: an issue panel (Acknowledge), a global page (the dashboard) and an admin page (Try it, registry, connection).
  - A **Rovo agent** with 6 actions, and a **`rovo:mcp` server** with 5 of them as tools.

**Connecting the two apps safely.** The Jira admin creates a one-time **connection code** and pastes it into Bitbucket. The code carries a random secret for that site, which both apps keep in Forge's secret storage. Every message is signed with **HMAC-SHA256 over a timestamp and the body**, so it can't be forged or replayed later. If Jira can't be reached, or anything unexpected happens, the merge check **fails closed**: a breaking change is never passed without being checked.

**One engine.** The Try it tab and real pull requests go through the same check code. Rovo and MCP use the same breaking-change and impact rules. What a judge tries in 5 minutes is what a real pull request does.

**Built to be trusted:**

- 410 automated tests: 269 for the Jira app and 141 for the Bitbucket app, including tests that run both apps together.
- Strict type checking and linting.
- Duplicate-safe: reruns and pushes never create a second work item. Each work item carries a hidden issue property, indexed so Blast Radius can find it again with JQL.
- Only a team's registered owner can acknowledge, whether in the panel or in Rovo.
- **Tested as a judge would test it:**
  - we installed both production apps from the share links on a brand-new Jira site and a brand-new Bitbucket workspace, both on the Free plan;
  - we then installed them on a fresh developer site, to test Rovo and MCP.

## How it meets the technology requirement

- Built on **Forge** in December 2026, after the 27 Oct 2026 start date. Both apps have a manifest and use many Forge modules:
  - `bitbucket:mergeCheck`, `bitbucket:workspaceSettingsMenuPage` and `trigger`;
  - `jira:issueContext`, `jira:globalPage`, `jira:adminPage` and `jira:entityProperty`;
  - `webtrigger` and `scheduledTrigger`;
  - `rovo:agent`, `action`, `rovo:mcp` and `rovo:skill`.
- Integrates **Jira**, **Bitbucket** and **Rovo**.
- Both apps install from a share link and run entirely on Forge, with no outside servers or databases.

## Best app with Atlassian MCP

Blast Radius offers its knowledge to coding agents through a **`rovo:mcp` server**. A developer using an MCP client (for example Claude Code or Cursor) can ask, while editing a contract:

- `check-contract-change`: "Here is the file before and after my edit. What breaks, and for which teams?"
- `impact-of-change`: "Which teams and open pull requests does a change to these operations affect?"
- `who-consumes`: "Who uses `GET /refunds/{refundId}`?"
- `draft-migration-note`: "Write the migration note for the Ledger team."
- `pending-acknowledgements`: "What's still waiting for sign-off?"

A **skill** (`api-contract-impact`) tells the agent when to call these tools: before changing an OpenAPI file, and with the complete file. It then tells the developer who is affected, so the change can be planned before the pull request exists.

**One deliberate limit:** coding agents can ask, but they **can't acknowledge**. Signing off for a team stays a human decision, in Jira or in Rovo, and only by that team's owner. The tools are read-only, and they never return people's account IDs.

The same actions power the Rovo agent, so humans in Jira and agents in an editor get the same answers from the same data.

## Also eligible: Best Agents

The **Blast Radius agent** (`rovo:agent`) has 6 actions: the 5 read-only ones above, plus `acknowledge-change`. A team owner can ask "what do I need to acknowledge?", review the changes, and sign off in the chat. It follows the same rule as the panel: only the team's registered owner can acknowledge, and the work item gets a comment saying it was done through Rovo. The reusable **`rovo:skill`** (`api-contract-impact`) and the actions are shared with the MCP server, so there is one set of rules for people and agents.

## Design

- **Help appears where people already work.** The panel shows up on the work item by itself, with a status badge; owners don't install or open anything extra.
- **Decisions first.** The merge check message starts with what to do ("Waiting for Ledger to acknowledge…"), then gives the details.
- **Every finding points to its source.** Each row in the Bitbucket report links to the exact line of the OpenAPI file, and each team's work item says exactly which operations break for that team.
- **Easy to try.** The Try it tab runs the whole story in about 5 minutes without Bitbucket, and everything except the Rovo agent works on sites without Rovo.

## Challenges we ran into

- **Bitbucket and Jira apps can't share code or call each other.** We built a signed, per-site connection between them, set up with a code the admin pastes once.
- **Bitbucket Free shows merge checks as recommendations only.** We made the result clear anyway: a failing check, a readable report and the Jira work items. Blocking the merge needs Bitbucket Premium, and the guide says so.
- **Coding agents shortened long files** when sending them to a tool, which hid changes. We made the tool report how many operations it compared, so the agent (and the developer) can tell when the input was incomplete.
- **Rovo isn't on every plan.** Everything except the agent works without it: the panel, the dashboard and the Try it tab cover the same tasks.
- **Testing like a stranger.** Installing from the share links on fresh Free-plan sites showed us several small problems that our own sites hid. We fixed them all before submitting.

## Accomplishments that we're proud of

- The full loop works end to end in production: from the pull request to the affected teams, their Jira work, their sign-off and the merge.
- A judge can see it all in 5 minutes without Bitbucket, using the real engine.
- People in Jira, people in Rovo and coding agents over MCP all get the same answer from one source of truth.

## What we learned

- The hard part of a breaking change is the coordination between people, more than the code.
- Forge lets two apps work as one product, with no servers to run.
- Testing on a fresh site, as a stranger would, finds problems you can't see on your own setup.

## What's next for Blast Radius

- More contract types: AsyncAPI events, webhooks and GraphQL.
- Building the registry from real usage, for example from service catalogs or Teamwork Graph, instead of by hand.
- Deprecation windows: "this field disappears on 1 March", with reminders counting down to the date.
- A Marketplace listing.

## Built with

Forge (UI Kit, Storage, web and scheduled triggers), Jira REST API, Bitbucket Code Insights, Rovo, `rovo:mcp`, JavaScript, React, OpenAPI.

## Try it

- Setup guide: [Judge guide: install and try Blast Radius](https://github.com/venkatarohithpesala/blast-radius/blob/main/docs/judge-guide.md)
- Jira app: [Install Blast Radius for Jira](https://developer.atlassian.com/console/install/3679d6b1-9cc7-4d78-8288-187c260d1d20?signature=AYABeMAs3rozXS71q3nlLIQX18kAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBia%2FdqQvdf5qZ8rcl%2BM24vwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDH4k%2F8jaE4297AsNcgIBEIA7BV1M8PQ4pyXrrnLJBLQxAJaajDIQlfg%2FDtHGEL5PwqP8%2B8iYmklLEZVXqotwPn3Q0W7EWHpomOCskfMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGFJ1aj9lu7834hpn3gve7NAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMUqNpnsocjYIVSGzfAgEQgDtBsdF8vqPgoNO0LjK5MLlUDrE3TpWvSJ2MEmxUSDt05y8RANzgrCxFOgu6DQdsLDEltF8WpSK7YMdu4QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYkTusHb5NgdKeuxHnEXVioAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwdNZilavWVAI0LILwCARCAO%2FW85Yq6Y62HAG%2FqXha07yu%2BGdPYFDoMwNZzvGA9B0AO4u6rCAm%2BXYIsuz2xpA04AV5B962jKIHaWqemAgAAAAAMAAAQAAAAAAAAAAAAAAAAAPlG7cjL5lM1tiq2BrqxnbP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIMvbVxQeP1sf5ZnAuWxmuaP%2BoGvuBD1itksM3y9UbI4%2Fnw%2BybqBqTzgNqfN2kDPyHIL5de592CbnKObTtOM9Sm1rg%3D&product=jira)
- Bitbucket app: [Install Blast Radius for Bitbucket](https://developer.atlassian.com/console/install/6f010c71-f1ea-423f-ad71-10549abf011a?signature=AYABeK58tAayMszkOS0wXrmeM%2F0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBia%2FdqQvdf5qZ8rcl%2BM24vwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDH4k%2F8jaE4297AsNcgIBEIA7BV1M8PQ4pyXrrnLJBLQxAJaajDIQlfg%2FDtHGEL5PwqP8%2B8iYmklLEZVXqotwPn3Q0W7EWHpomOCskfMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGFJ1aj9lu7834hpn3gve7NAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMUqNpnsocjYIVSGzfAgEQgDtBsdF8vqPgoNO0LjK5MLlUDrE3TpWvSJ2MEmxUSDt05y8RANzgrCxFOgu6DQdsLDEltF8WpSK7YMdu4QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYkTusHb5NgdKeuxHnEXVioAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwdNZilavWVAI0LILwCARCAO%2FW85Yq6Y62HAG%2FqXha07yu%2BGdPYFDoMwNZzvGA9B0AO4u6rCAm%2BXYIsuz2xpA04AV5B962jKIHaWqemAgAAAAAMAAAQAAAAAAAAAAAAAAAAAIZQMMyBMG7GKaADhhCHvVr%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKJ6wHbaAA%2BRepGP6UQQdDRs14wk7vgxK6ZzFSF2fZp%2FqwWnAtosKtOECSQ5kR%2FOXFVtb5tDoALl7fhYPbXnwUL%2FX4%3D&product=bitbucket)
- Video: [Watch the 3.5 minute demo on YouTube](https://youtu.be/W-1lKN9PBps)

**Good to know:**

- The 5-minute **Try it** test needs only Jira, on any plan, including Free.
- The **Rovo agent** needs a site with Rovo. A free developer site (go.atlassian.com/cloud-dev) includes it.
- The **MCP tools** must be switched on once by an org admin (the guide shows where).
- On **Bitbucket Free**, the check shows as a recommendation; making it block the merge needs Bitbucket Premium.
