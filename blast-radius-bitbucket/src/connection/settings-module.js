// @ts-check
/**
 * Recognising calls from the Blast Radius workspace settings page.
 * Kept in its own file so tests can import it (src/settings.js imports
 * @forge/resolver, which only works inside Forge).
 */

/** Must match the bitbucket:workspaceSettingsMenuPage module key in manifest.yml. */
export const SETTINGS_MODULE_KEY = 'blast-radius-settings';
/** The module type Bitbucket reports in the resolver context. */
export const SETTINGS_MODULE_TYPE = 'bitbucket:workspaceSettingsMenuPage';

/**
 * True when a resolver call comes from our settings page.
 *
 * Jira puts the module key in `context.moduleKey`; Bitbucket (seen live,
 * 8 Dec 2026) leaves it empty and describes the page in `context.extension`
 * instead ({ type: "bitbucket:workspaceSettingsMenuPage", workspace, location }).
 * Either is accepted; a call carrying neither is refused.
 *
 * @param {any} context  The Forge resolver context.
 */
export function isSettingsPageCall(context) {
  if (context?.moduleKey) return context.moduleKey === SETTINGS_MODULE_KEY;
  return context?.extension?.type === SETTINGS_MODULE_TYPE;
}

/**
 * What a refused call looked like, for the logs: field NAMES only (and the
 * extension type), never values such as account or workspace ids.
 * @param {any} context
 */
export function describeContext(context) {
  const extension = context?.extension;
  return {
    moduleKey: typeof context?.moduleKey === 'string' ? context.moduleKey : null,
    extensionType: typeof extension?.type === 'string' ? extension.type : null,
    contextFields: context && typeof context === 'object' ? Object.keys(context).sort() : [],
    extensionFields: extension && typeof extension === 'object' ? Object.keys(extension).sort() : [],
  };
}
