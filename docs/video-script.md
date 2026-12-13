# Blast Radius: video script

**Length:** about 3 min 30 s. The voice is about 330 words (about 2½ minutes at a calm pace); the rest is time for the screen to show what happens.

**How to make it:**
1. Paste each scene's **Voice** text into the AI voice tool. Make one audio clip per scene.
2. Record the screen for each scene while listening to its clip, doing what **Screen** says.
3. In the editor, put clip and recording together, cut the waiting time, zoom on the **Zoom** moments, and turn on captions.

**Where to record:** your demo site (one-atlas-hfgv) and the vr-codegeist Bitbucket workspace. They have Rovo and real data. Use full screen (**F11**) so no browser icons show.

---

## Scene 1: the problem (0:00 to 0:20)

**Screen:** a title card on a dark background: **"One API change. Three teams. Who knew?"** Then a simple drawing: one box, "Payments API", with arrows to "Checkout" and "Ledger".

**Voice:**
> When one team changes an API, other teams' code can break. The pull request looks harmless. The tests pass. And the teams that depended on it find out in production.

## Scene 2: what Blast Radius does (0:20 to 0:35)

**Screen:** title card: **Blast Radius**, the app icon, and the tagline "Know who your API change breaks before you merge."

**Voice:**
> Blast Radius fixes that inside Bitbucket and Jira. It finds which teams a breaking change affects, creates their work in Jira, and holds the pull request until they sign off.

## Scene 3: a breaking pull request (0:35 to 1:05)

**Screen:**
1. Bitbucket: the pull request "Stop returning refund currency", **Files changed** tab, showing the two deleted `currency` lines in `Refund`.
2. The **Blast Radius** check: **Did not pass**.
3. Open the report: 3 breaking changes, **Checkout** and **Ledger**, and their work items.

**Zoom:** on "Did not pass" and on the report's "Affected teams" line.

**Voice:**
> Here, the payments team removes a field from refunds. Blast Radius compares the API contract before and after, finds three breaking changes, and checks who actually uses them. Two teams are affected: Checkout and Ledger. So the check fails, and the report shows exactly what breaks, and for whom.

## Scene 4: the team's work item (1:05 to 1:35)

**Screen:**
1. Jira: open the **Checkout** work item that Blast Radius created.
2. Scroll the description: "What breaks for Checkout".
3. The **Blast Radius** panel on the right. Click **Acknowledge**. It turns green.

**Zoom:** on the Acknowledge button, then on the green "Acknowledged".

**Voice:**
> Each affected team gets a work item in its own Jira space, assigned to its owner. It says exactly what breaks for that team. When the team has a plan, the owner clicks Acknowledge. Only the registered owner can do this.

## Scene 5: Rovo (1:35 to 1:55)

**Screen:**
1. **Ask Rovo**, then **Blast Radius** agent.
2. Type: `What do I need to acknowledge?` The answer lists Ledger.
3. Type: `Acknowledge` and the Ledger key. Rovo replies "Done".

**Voice:**
> Owners can also ask Rovo. The Blast Radius agent knows what's waiting for you, and you can acknowledge right in the chat, with the same rules as the panel.

## Scene 6: the check passes (1:55 to 2:15)

**Screen:**
1. Bitbucket: click **Rerun** on the check.
2. It turns **passed**. The report says "Acknowledged 2 of 2".
3. Click **Merge**.

**Zoom:** on the green check.

**Voice:**
> Back in Bitbucket, both teams have signed off, so the check passes and the change can merge. On Bitbucket Premium, the check can be required, so nobody merges before every team is ready.

## Scene 7: the dashboard (2:15 to 2:40)

**Screen:**
1. Jira, then **Apps, then Blast Radius**: the number tiles.
2. Click **Dependency map**: which teams use which API.
3. Click **Activity**: the timeline of this pull request.

**Voice:**
> Leads get the full picture: pull requests that are blocked, teams still waiting, and a map of who depends on which API. Teams that are slow to sign off get a daily reminder, without spam.

## Scene 8: coding agents over MCP (2:40 to 3:10)

**Screen:** a terminal or editor with `openapi.yaml` open, **no product logos or splash screens visible**.
1. Ask: `I want to remove currency from Refund. What breaks?`
2. The agent calls the Blast Radius tool and answers: Checkout and Ledger, with the operations.

**Zoom:** on the answer naming the two teams.

**Voice:**
> And it works before the pull request even exists. Blast Radius offers its knowledge as MCP tools, so a coding agent can ask what a change would break while you edit the contract. Agents can ask, but only people can sign off.

## Scene 9: for judges, and the close (3:10 to 3:30)

**Screen:**
1. Jira admin, then Blast Radius, then **Try it** tab (crop out any DEV label).
2. End card: **Blast Radius**, the tagline, and "Built on Forge, with Jira, Bitbucket and Rovo".

**Voice:**
> To try it yourself, the Try it tab runs this whole story in five minutes with sample data, with no Bitbucket needed. Blast Radius runs entirely on Forge. Know who your change breaks before you merge.

---

## Checklist before recording

- [ ] Fresh pull request in vr-codegeist: two teams waiting, nothing acknowledged yet.
- [ ] Full screen (F11). No bookmarks bar and no other extensions' icons.
- [ ] No connection codes, install links or tokens on screen.
- [ ] MCP scene: only terminal text, no logos.
- [ ] Music: none, or a track whose licence you have checked.
- [ ] Captions on.
- [ ] Final length under 5 minutes. Uploaded to YouTube as **Public**.
