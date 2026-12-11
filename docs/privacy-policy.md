# Blast Radius: Privacy Policy

_Last updated: 10 December 2026_

Blast Radius is made of two Atlassian Forge apps: **Blast Radius for Jira** and **Blast Radius for Bitbucket**. They help software teams see which teams are affected by a breaking API change and track each team's sign-off. This policy explains what data the apps use, where it is kept, and who can see it.

## The short version

- All data stays inside Atlassian's cloud, in the Forge storage of **your own** Jira site and Bitbucket workspace.
- The apps don't use any outside servers, analytics, advertising or tracking.
- The developer doesn't receive, sell or share your data.

## What the apps store

**Blast Radius for Jira** stores the following in your site's Forge storage:

- **The consumer registry** your admins enter: API names, repository names, contract file paths, team names, Jira space keys, the operations each team uses, and each team owner's **Atlassian account ID**.
- **Pull request records**, for each pull request that changes a registered API contract:
  - repository, pull request number, title, source branch and commit;
  - the breaking changes found;
  - the affected teams and their Jira work item keys;
  - who acknowledged, as an **account ID**, and when;
  - whether it is open, merged or declined;
  - a short history of events.
- **Reminder counts**, which record when a team was last reminded.
- **Connection data**: a randomly generated signing secret in Forge's encrypted secret storage, together with when it was created and the **account ID** of the admin who created it, and the time Bitbucket last contacted the site.

**Blast Radius for Bitbucket** stores its connection to your Jira site: the site's Blast Radius address, the signing secret, when it was saved, and the **account ID** of the admin who saved it. It keeps this in encrypted secret storage.

**Atlassian account IDs** are the only personal data the apps store. They don't store names, email addresses or passwords.

## What the apps read and create

- **Bitbucket:** when a pull request is checked, the app reads the API contract files (OpenAPI) it changes. It compares the versions to find breaking changes. **File contents are not stored.**
- **Jira:** the app creates and links migration work items, adds comments (for example acknowledgements and reminders that mention team owners), and adds a label and a small property to its work items. On the pull request, Bitbucket shows a Blast Radius check and report.
- **Between the apps:** the Bitbucket app sends the pull request details and breaking changes to **your** paired Jira site only. It signs every message, and it can only send to Atlassian web trigger addresses.

## Rovo and AI tools

Blast Radius offers a Rovo agent and tools. Rovo is Atlassian's own AI. If a site admin chooses to enable external MCP access, AI tools that your users connect (for example coding assistants) receive the answers those tools return. These answers include team names, operations, work item keys and pull request details. Blast Radius doesn't send data to any AI service itself.

## Who can see the data

- People in your Jira site and Bitbucket workspace, according to your Atlassian permissions.
- The developer **can't** read your app storage. Atlassian's Forge platform keeps diagnostic logs: event names, ids (including account IDs), repository names, work item keys, counts and error messages, but never secrets or file contents. The developer can see them only where your admin allows Atlassian to share app logs.

## How long data is kept

Data stays in your site's Forge storage while the app is installed. You can change or remove the registry at any time on the admin page. When the app is uninstalled, Atlassian deletes its stored data according to Forge's data retention rules.

## Security

- Messages between the apps are signed (HMAC-SHA256) and expire after 5 minutes.
- Each Jira site has its own secret, which admins can replace or remove at any time.
- Secrets are kept only in Forge's encrypted secret storage, and never in logs.

## Contact

Questions about privacy: Venkata Rohith Pesala. Contact details are at [vrpesala.com](https://vrpesala.com).
