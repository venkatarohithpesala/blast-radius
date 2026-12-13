/**
 * Blast Radius panel, shown on work items Blast Radius created
 * (right-hand side of the work item view; manifest: jira:issueContext).
 *
 *   Migration work item (e.g. CHK-1): what breaks for this team, the status,
 *     and the Acknowledge button for the team owner.
 *   Provider work item (e.g. PAY-1): every affected team and its status, and
 *     the current merge check message.
 *
 * Only UI Kit components from @forge/react are used. Data comes from the
 * resolvers in src/panel.js; the work item and the user are taken from the
 * Forge context on the server, so nothing here needs to send ids.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Code,
  DynamicTable,
  EmptyState,
  Inline,
  Link,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  User,
} from '@forge/react';
import { invoke } from '@forge/bridge';

/** Lozenge look per team status. */
const STATUS_LOZENGE = {
  waiting: { appearance: 'moved', label: 'Needs acknowledgement' },
  acknowledged: { appearance: 'success', label: 'Acknowledged' },
  not_affected: { appearance: 'default', label: 'Not affected any more' },
};

const App = () => {
  const [state, setState] = useState({ loading: true, view: null, error: null });
  const [busy, setBusy] = useState(false);
  const [justAcknowledged, setJustAcknowledged] = useState(false);

  useEffect(() => {
    invoke('getPanel')
      .then((response) =>
        response?.ok
          ? setState({ loading: false, view: response.view, error: null })
          : setState({ loading: false, view: null, error: response?.error ?? 'Could not load Blast Radius data.' }),
      )
      .catch(() => setState({ loading: false, view: null, error: 'Could not load Blast Radius data.' }));
  }, []);

  const onAcknowledge = async () => {
    setBusy(true);
    try {
      const response = await invoke('acknowledge');
      if (response?.ok) {
        setState({ loading: false, view: response.view, error: null });
        setJustAcknowledged(true);
      } else {
        setState((previous) => ({ ...previous, error: response?.error ?? 'Could not acknowledge.' }));
      }
    } catch {
      setState((previous) => ({ ...previous, error: 'Could not acknowledge. Please try again.' }));
    } finally {
      setBusy(false);
    }
  };

  if (state.loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner label="Loading Blast Radius" />
        <Text>Loading…</Text>
      </Inline>
    );
  }

  const { view, error } = state;
  if (!view) {
    return error ? (
      <SectionMessage appearance="error" title="Blast Radius">
        <Text>{error}</Text>
      </SectionMessage>
    ) : (
      <EmptyState header="No Blast Radius data" description="This work item is not linked to a pull request checked by Blast Radius." />
    );
  }

  return (
    <Stack space="space.200">
      <PullRequestLine view={view} />
      <ClosedNotice view={view} />
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {view.role === 'migration' && view.team ? (
        <MigrationView view={view} busy={busy} onAcknowledge={onAcknowledge} justAcknowledged={justAcknowledged} />
      ) : (
        <ProviderView view={view} />
      )}
    </Stack>
  );
};

/**
 * "vr-codegeist/payments-api · PR #2: Simplify refunds…" as a link.
 * Sample pull requests (admin page, Try it tab) have no Bitbucket page: plain text.
 */
const PullRequestLine = ({ view }) => (
  <Stack space="space.050">
    <Text>
      <Strong>{view.apiName}</Strong> change in{' '}
      {view.pullRequest.url ? (
        <Link href={view.pullRequest.url} openNewTab>
          PR #{view.pullRequest.id}
          {view.pullRequest.title ? `: ${view.pullRequest.title}` : ''}
        </Link>
      ) : (
        `PR #${view.pullRequest.id}${view.pullRequest.title ? `: ${view.pullRequest.title}` : ''}`
      )}
    </Text>
    <Text size="small" color="color.text.subtlest">
      {view.pullRequest.repositoryName}
      {view.pullRequest.sourceBranch ? ` · ${view.pullRequest.sourceBranch}` : ''} · updated {formatTime(view.updatedAt)}
    </Text>
  </Stack>
);

/**
 * Merged or declined: say what that means for the person looking.
 * Nothing is shown while the pull request is open.
 */
const ClosedNotice = ({ view }) => {
  const { state, closedAt, mergedBeforeAcknowledgement } = view.pullRequest;
  if (state === 'declined') {
    return (
      <SectionMessage appearance="information" title={`Pull request declined${closedAt ? ` on ${formatTime(closedAt)}` : ''}`}>
        <Text>These breaking changes will not ship. Nothing needs to be migrated for this pull request.</Text>
      </SectionMessage>
    );
  }
  if (state !== 'merged') return null;
  const title = `Pull request merged${closedAt ? ` on ${formatTime(closedAt)}` : ''}`;
  if (view.role === 'migration' && view.team?.status === 'waiting') {
    return (
      <SectionMessage appearance="error" title={title}>
        <Text>
          It was merged before {view.team.name} acknowledged, so these changes may already be live. Check your
          integration now. You can still acknowledge below to record that the team has handled it.
        </Text>
      </SectionMessage>
    );
  }
  return (
    <SectionMessage appearance={mergedBeforeAcknowledgement.length > 0 ? 'warning' : 'success'} title={title}>
      <Text>
        {mergedBeforeAcknowledgement.length > 0
          ? `Merged before ${mergedBeforeAcknowledgement.join(', ')} acknowledged. Their work items have a warning.`
          : 'Every affected team had acknowledged.'}
      </Text>
    </SectionMessage>
  );
};

const MigrationView = ({ view, busy, onAcknowledge, justAcknowledged }) => {
  const { team } = view;
  const lozenge = STATUS_LOZENGE[team.status];
  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Text>
          <Strong>{team.name}</Strong>
        </Text>
        <Lozenge appearance={lozenge.appearance}>{lozenge.label}</Lozenge>
      </Inline>

      <Stack space="space.050">
        <Text>What breaks for {team.name}:</Text>
        <List type="unordered">
          {team.changes.map((change) => (
            <ListItem key={`${change.operation}|${change.detail}`}>
              <Code>{change.operation}</Code> {change.detail}
            </ListItem>
          ))}
        </List>
      </Stack>

      {team.status === 'waiting' && view.canAcknowledge && (
        <SectionMessage appearance="warning" title="Your acknowledgement is needed">
          <Stack space="space.100">
            <Text>
              {view.pullRequest.state === 'merged'
                ? `Acknowledge once ${team.name} has checked and updated its integration.`
                : `Acknowledge once ${team.name} has reviewed these changes and planned the migration. The pull request stays blocked until every affected team has acknowledged.`}
            </Text>
            <Inline>
              <LoadingButton appearance="primary" isLoading={busy} onClick={onAcknowledge}>
                Acknowledge
              </LoadingButton>
            </Inline>
          </Stack>
        </SectionMessage>
      )}

      {team.status === 'waiting' && !view.canAcknowledge && view.pullRequest.state !== 'declined' && (
        <SectionMessage appearance="information" title="Waiting for the team owner">
          <Inline space="space.050" alignBlock="center" shouldWrap>
            <Text>Only</Text>
            <User accountId={team.owner} />
            <Text>can acknowledge for {team.name}.</Text>
          </Inline>
          <Text>If no name shows, or it is the wrong person, ask a Jira admin to fix the owner in the Blast Radius registry.</Text>
        </SectionMessage>
      )}

      {team.status === 'acknowledged' && team.acknowledgement && (
        <SectionMessage appearance="success" title={justAcknowledged ? 'Thanks, acknowledged' : 'Acknowledged'}>
          <Stack space="space.100">
            <Inline space="space.050" alignBlock="center" shouldWrap>
              <User accountId={team.acknowledgement.accountId} />
              <Text>acknowledged on {formatTime(team.acknowledgement.at)}.</Text>
            </Inline>
            {view.pullRequest.state === 'open' && (
              <Text>
                {view.pullRequest.sample
                  ? 'To see the sample pull request update, click Refresh on the Try it tab (Jira settings → Apps → Blast Radius).'
                  : "The pull request's Blast Radius check updates on its next run (push, or Rerun in Bitbucket)."}
              </Text>
            )}
          </Stack>
        </SectionMessage>
      )}

      {team.status === 'not_affected' && (
        <SectionMessage appearance="information" title="Not affected any more">
          <Text>A later push to the pull request no longer breaks anything {team.name} uses. No action is needed.</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

const ProviderView = ({ view }) => (
  <Stack space="space.200">
    {/* Once merged or declined, ClosedNotice above says what happened instead. */}
    {view.pullRequest.state === 'open' && (
      <SectionMessage appearance={view.passing ? 'success' : 'warning'} title={view.passing ? 'Ready to merge' : 'Blocked'}>
        <Text>{view.verdictMessage}</Text>
      </SectionMessage>
    )}
    {view.teams.length > 0 && (
      <DynamicTable
        caption="Affected teams"
        head={{
          cells: [
            { key: 'team', content: 'Team' },
            { key: 'item', content: 'Work item' },
            { key: 'status', content: 'Status' },
          ],
        }}
        rows={view.teams.map((team) => ({
          key: team.consumerId,
          cells: [
            { key: 'team', content: team.name },
            { key: 'item', content: team.issueKey ?? '–' },
            {
              key: 'status',
              content: <Lozenge appearance={STATUS_LOZENGE[team.status].appearance}>{STATUS_LOZENGE[team.status].label}</Lozenge>,
            },
          ],
        }))}
      />
    )}
  </Stack>
);

/** "5 Dec 2026, 18:40" in the viewer's own locale and time zone. */
function formatTime(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
