/**
 * Where the dashboard's "Try it" buttons go: this app's admin page in Jira
 * settings, whose first tab is Try it.
 */

/**
 * The admin page (Try it, Registry, ...) of this app: /jira/settings/apps/<app id>/<environment id>.
 * Both ids come from the module's localId
 * (ari:cloud:ecosystem::extension/<app id>/<environment id>/static/<module key>);
 * null if it does not have that shape, and then no button is shown.
 * @param {string | undefined} localId
 * @returns {string | null}
 */
export function adminPagePath(localId) {
  const match = /extension\/([0-9a-f-]{36})\/([0-9a-f-]{36})\//i.exec(localId ?? '');
  return match ? `/jira/settings/apps/${match[1]}/${match[2]}` : null;
}
