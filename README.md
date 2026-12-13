# Blast Radius

Know who your API change breaks before you merge, and get their sign-off in Jira.

Blast Radius is an app for Jira, Bitbucket and Rovo, built on Atlassian Forge for Atlassian Codegeist 2026.

<img src="docs/brand/blast-radius-icon.png" alt="Blast Radius icon" width="120">

## Watch the demo

[![Watch the 3.5 minute demo on YouTube](https://img.youtube.com/vi/W-1lKN9PBps/maxresdefault.jpg)](https://youtu.be/W-1lKN9PBps)

[Watch the 3.5 minute demo on YouTube](https://youtu.be/W-1lKN9PBps)

## The problem, in a short story

A company has three teams:

- **Payments** owns the refunds API. It shares refund data with the other two teams.
- **Checkout** uses that data to give customers their money back.
- **Ledger** uses it to keep the company's books.

One Friday, the Payments team deletes a field it thinks nobody uses: `currency`. The code review looks fine. The tests pass. The change goes live.

On Monday, Checkout can't refund customers, and Ledger's books don't add up. Payments never knew who depended on that field, and nobody warned the other teams.

Tools that compare API files can tell you a change is "breaking". What they can't tell you is **who** uses the part that changed, **whether those people know**, and **whether they are ready**. Today that knowledge lives in someone's head, an old wiki page or a chat thread.

## What Blast Radius does

Blast Radius turns a breaking API change into a clear agreement between teams, inside the tools they already use.

1. **It spots the break.** When a pull request (a proposed code change in Bitbucket) changes an API description file (OpenAPI), Blast Radius compares the old and new versions. It finds removed operations and fields, new required inputs and changed types.
2. **It finds who is affected.** Each team registers which parts of the API it uses. Blast Radius matches the changes against that list, so a change nobody uses doesn't block anyone.
3. **It creates the work.** Each affected team gets a work item (a task) in its own Jira space, assigned to the team's owner. It says exactly what breaks for that team.
4. **It holds the pull request.** The Bitbucket check does not pass until every affected team's owner clicks **Acknowledge** in Jira. Then it passes, and the change can be merged.
5. **It follows up.** Owners who are still holding up a pull request get one reminder a day, at most three per change.

It also offers:

- **A dashboard** in Jira: blocked pull requests, teams still waiting, a map of which team uses which API, and an activity log.
- **A Rovo agent.** Ask "who uses GET /refunds/{refundId}?" or "what do I need to acknowledge?". Team owners can sign off right in the chat.
- **Tools for coding agents (MCP).** An AI coding assistant can ask "what would this change break?" while the developer is still editing the file, before a pull request exists. Agents can ask questions, but only people can sign off.
- **A Try it tab** that runs the whole story in Jira in about 5 minutes, with no Bitbucket needed. It uses the same checking code as a real pull request.

## Who it is for

Teams that share internal APIs: backend and platform engineers, tech leads, API owners and engineering managers.

- **API owners** learn who they are about to break while they can still change course.
- **Teams that use the API** get a clear task in their own backlog instead of an outage.
- **Managers** see which changes are waiting on which teams.

## Try it

- **Step-by-step guide for judges and testers:** [docs/judge-guide.md](docs/judge-guide.md). It covers installing both apps, the 5-minute Try it test, Rovo, MCP and a real Bitbucket pull request. The sample files are included.
- **Sample files:** [docs/judge-kit/](docs/judge-kit/) has a sample API file and a sample team registry.

## What is in this repository

| Folder | What it is |
|---|---|
| `blast-radius-jira/` | The Jira app: receives checks, decides the result, creates work items, the Acknowledge panel, the dashboard, the admin pages, reminders, the Rovo agent and the MCP tools. |
| `blast-radius-bitbucket/` | The Bitbucket app: the merge check, the pull request report, and the settings page that connects Bitbucket to Jira. |
| `docs/` | The judge guide, sample files, the Devpost write-up, the video script, the privacy policy and the app icon. |

## How it is built

Everything runs on **Forge**, Atlassian's platform for apps. There are no outside servers, databases or paid services.

It is two Forge apps, because a Forge Bitbucket app can't call Jira directly:

- The **Bitbucket app** runs each time code is pushed to a pull request. It reads the API file before and after the change, compares them, and sends the result to the Jira app. It then shows Jira's answer as the check result and as a report on the pull request, with one row per breaking change, linked to the exact line in the file.
- The **Jira app** keeps the team registry and a record of each pull request in Forge storage. It decides the result, creates and links the work items, shows the panel and the dashboard, sends the daily reminders, and powers the Rovo agent and the MCP tools.

**How the two apps trust each other.** A Jira admin creates a one-time connection code and pastes it into Bitbucket. Both apps then share a secret, kept in Forge's encrypted storage, and every message between them is signed (HMAC-SHA256 over a timestamp and the message). A forged or replayed message is rejected. If anything goes wrong, the check fails safely: a breaking change is never passed without being checked.

**Quality.** 410 automated tests (269 for the Jira app, 141 for the Bitbucket app), including tests that run both apps together, plus type checking and linting. Both production apps were installed from their share links on brand-new Free-plan sites and tested the way a judge would.

## Privacy

The apps keep all data inside the customer's own Jira site and Bitbucket workspace. The only personal data they store is Atlassian account IDs (for team owners and sign-offs). No outside servers, analytics or tracking. Details: [docs/privacy-policy.md](docs/privacy-policy.md).

## For developers

You need Node.js 22 or newer and the Forge CLI (`npm install -g @forge/cli`).

Run the checks for each app:

```
cd blast-radius-jira
npm install
npm run check        # lint, type check and all tests

cd ../blast-radius-bitbucket
npm install
npm run check
```

To run your own copy, register each app under your own Atlassian developer account (`forge register`), then `forge deploy` and `forge install`. Deploy the Jira app first, because the Bitbucket app sends its results to it. The judge guide explains the setup inside Jira and Bitbucket.

## License

MIT. See [LICENSE](LICENSE).
