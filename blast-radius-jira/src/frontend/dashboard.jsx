/**
 * Blast Radius dashboard (Jira → Apps → Blast Radius; manifest: jira:globalPage).
 *
 *   Tiles            – blocked pull requests, waiting acknowledgements, breaking
 *                      changes caught, teams and APIs.
 *   Pull requests    – every checked PR: its teams (acknowledged or waiting) and status.
 *   Waiting on teams – who is holding up which PR, for how long, reminders sent.
 *   Dependency map   – per API: which team uses which operation; operations an
 *                      open PR breaks are marked.
 *   Activity         – what happened recently, newest first.
 *
 * Only UI Kit components from @forge/react are used. All data comes from the
 * read-only resolver in src/dashboard.js (built by src/dashboard/build-dashboard.js).
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  HorizontalBarChart,
  Icon,
  Inline,
  Link,
  LoadingButton,
  Lozenge,
  SectionMessage,
  SectionMessageAction,
  Select,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Tooltip,
  User,
  xcss,
} from '@forge/react';
import { invoke, router, view } from '@forge/bridge';
import { adminPagePath } from './admin-page-path.js';

/** Rows per table page. */
const ROWS_PER_PAGE = 10;
/** The dependency grid shows one column per team up to this many; beyond it, a list. */
const MAX_TEAM_COLUMNS = 8;

/** Status of a pull request → lozenge. Status colours always come with a text label. */
const PR_STATUS = {
  blocked: { appearance: 'removed', label: 'Blocked' },
  ready: { appearance: 'success', label: 'Ready to merge' },
  no_impact: { appearance: 'default', label: 'No team affected' },
  merged: { appearance: 'new', label: 'Merged' },
  declined: { appearance: 'default', label: 'Declined' },
  inactive: { appearance: 'default', label: 'Inactive (14+ days)' },
};

/** Activity events → lozenge. */
const EVENTS = {
  pr_checked: { appearance: 'default', label: 'Checked' },
  team_affected: { appearance: 'moved', label: 'Team affected' },
  acknowledged: { appearance: 'success', label: 'Acknowledged' },
  acknowledgement_reset: { appearance: 'removed', label: 'Acknowledgement reset' },
  team_no_longer_affected: { appearance: 'default', label: 'No longer affected' },
  migration_issue_created: { appearance: 'new', label: 'Work item created' },
  provider_issue_linked: { appearance: 'new', label: 'Provider work item' },
  reminder_sent: { appearance: 'inprogress', label: 'Reminder sent' },
  pr_merged: { appearance: 'new', label: 'Merged' },
  pr_declined: { appearance: 'default', label: 'Declined' },
};

const tileStyle = xcss({
  backgroundColor: 'elevation.surface.raised',
  boxShadow: 'elevation.shadow.raised',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
  minWidth: '180px',
  flexGrow: 1,
});

const panelStyle = xcss({ paddingTop: 'space.200' });

const App = () => {
  const [state, setState] = useState({ loading: true, dashboard: null, error: null });
  const [refreshing, setRefreshing] = useState(false);
  const [adminPath, setAdminPath] = useState(null);

  useEffect(() => {
    view
      .getContext()
      .then((context) => setAdminPath(adminPagePath(context?.localId)))
      .catch(() => setAdminPath(null));
  }, []);

  const load = async () => {
    try {
      const response = await invoke('getDashboard');
      setState(
        response?.ok
          ? { loading: false, dashboard: response.dashboard, error: null }
          : { loading: false, dashboard: null, error: response?.error ?? 'Could not load Blast Radius data.' },
      );
    } catch {
      setState({ loading: false, dashboard: null, error: 'Could not load Blast Radius data.' });
    }
  };

  useEffect(() => {
    load();
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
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
  if (state.error) {
    return (
      <SectionMessage appearance="error" title="Blast Radius could not load">
        <Text>{state.error}</Text>
      </SectionMessage>
    );
  }

  const { dashboard } = state;
  const { totals } = dashboard;
  const now = Date.parse(dashboard.generatedAt);

  return (
    <Stack space="space.300">
      {/* No page heading: Jira already shows the module title ("Blast Radius"). */}
      <Inline spread="space-between" alignBlock="center" space="space.200">
        <Text color="color.text.subtle">
          Breaking API changes in pull requests, the teams they affect, and who still has to acknowledge. Updated{' '}
          {age(dashboard.generatedAt, now)}.
        </Text>
        <LoadingButton onClick={refresh} isLoading={refreshing}>
          Refresh
        </LoadingButton>
      </Inline>

      {totals.apis === 0 && (
        <SectionMessage
          appearance="information"
          title="No APIs registered yet"
          actions={
            adminPath
              ? [
                  <SectionMessageAction key="try-it" onClick={() => router.navigate(adminPath)}>
                    Try it with sample data (Jira admins)
                  </SectionMessageAction>,
                ]
              : []
          }
        >
          <Text>
            A Jira administrator adds APIs and the teams that use them in Jira settings → Apps → Blast Radius. Pull
            requests that change a registered OpenAPI file then show up here.
          </Text>
        </SectionMessage>
      )}

      {/* Two even rows: what needs attention now, then what Blast Radius covers. */}
      <Stack space="space.200">
        <Inline space="space.200" shouldWrap>
          <Tile label="Pull requests blocked" value={totals.blockedPullRequests} />
          <Tile label="Acknowledgements waiting" value={totals.waitingAcknowledgements} />
          <Tile label="Merged before acknowledgement" value={totals.mergedBeforeAcknowledgement} />
        </Inline>
        <Inline space="space.200" shouldWrap>
          <Tile label="Breaking changes caught (30 days)" value={totals.breakingChangesCaught} />
          <Tile label="Consumer teams" value={totals.teams} />
          <Tile label="APIs watched" value={totals.apis} />
        </Inline>
      </Stack>

      <Tabs id="blast-radius-dashboard">
        <TabList>
          <Tab>Pull requests</Tab>
          <Tab>{`Waiting on teams (${dashboard.waiting.length})`}</Tab>
          <Tab>Dependency map</Tab>
          <Tab>Activity</Tab>
        </TabList>
        <TabPanel>
          <Box xcss={panelStyle}>
            <PullRequests
              rows={dashboard.pullRequests}
              truncated={dashboard.truncated.pullRequests}
              now={now}
              adminPath={adminPath}
            />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={panelStyle}>
            <Waiting rows={dashboard.waiting} />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={panelStyle}>
            <DependencyMap apis={dashboard.apis} />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={panelStyle}>
            <Activity rows={dashboard.activity} truncated={dashboard.truncated.activity} now={now} />
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

/** One headline number. */
const Tile = ({ label, value }) => (
  <Box xcss={tileStyle}>
    <Stack space="space.050">
      <Text size="small" color="color.text.subtle">
        {label}
      </Text>
      <Heading as="div" size="xlarge">
        {String(value)}
      </Heading>
    </Stack>
  </Box>
);

// ---------------------------------------------------------------------------
// Pull requests

const PullRequests = ({ rows, truncated, now, adminPath }) => {
  if (rows.length === 0) {
    return (
      <EmptyState
        width="wide"
        header="No pull requests checked yet"
        description="When a pull request changes a registered OpenAPI file, Blast Radius checks it and it appears here. To see it work right away, a Jira administrator can open Jira settings → Apps → Blast Radius → Try it."
        primaryAction={
          adminPath ? (
            <Button appearance="primary" onClick={() => router.navigate(adminPath)}>
              Open Try it
            </Button>
          ) : undefined
        }
      />
    );
  }
  const head = {
    cells: [
      { key: 'pr', content: 'Pull request' },
      { key: 'api', content: 'API' },
      { key: 'changes', content: 'Breaking changes' },
      { key: 'teams', content: 'Affected teams' },
      { key: 'status', content: 'Status' },
      { key: 'provider', content: 'Provider work item' },
      { key: 'activity', content: 'Last activity' },
    ],
  };
  const tableRows = rows.map((row) => ({
    key: row.key,
    cells: [
      { key: 'pr', content: <PullRequestLink pullRequest={row} /> },
      { key: 'api', content: row.apiName },
      { key: 'changes', content: String(row.breakingChanges) },
      { key: 'teams', content: <TeamLozenges teams={row.teams} /> },
      { key: 'status', content: <PullRequestStatus row={row} now={now} /> },
      { key: 'provider', content: row.providerWorkItem ? <WorkItemLink workItem={row.providerWorkItem} /> : '—' },
      { key: 'activity', content: <When at={row.lastActivity} now={now} /> },
    ],
  }));
  return (
    <Stack space="space.100">
      <DynamicTable caption="Pull requests checked by Blast Radius" head={head} rows={tableRows} rowsPerPage={ROWS_PER_PAGE} />
      {truncated && <Text color="color.text.subtle">Showing the most relevant pull requests only.</Text>}
    </Stack>
  );
};

/**
 * The PR's status; a merged PR that some team had not acknowledged says who,
 * because those teams may already be broken.
 */
const PullRequestStatus = ({ row, now }) => {
  const status = PR_STATUS[row.status] ?? { appearance: 'default', label: row.status };
  const lozenge = <Lozenge appearance={status.appearance}>{status.label}</Lozenge>;
  if (row.status === 'merged' && row.mergedBeforeAcknowledgement.length > 0) {
    return (
      <Stack space="space.050">
        {lozenge}
        <Tooltip content="The pull request was merged while these teams had not acknowledged. They were warned on their work items.">
          <Lozenge appearance="removed">{`Before ${row.mergedBeforeAcknowledgement.join(', ')} acknowledged`}</Lozenge>
        </Tooltip>
      </Stack>
    );
  }
  if (row.closedAt) {
    return (
      <Tooltip content={`${status.label} ${age(row.closedAt, now)}`}>
        {lozenge}
      </Tooltip>
    );
  }
  return lozenge;
};

/** Each team as a lozenge: green = acknowledged, yellow = waiting; the tooltip says more. */
const TeamLozenges = ({ teams }) => {
  if (teams.length === 0) return <Text color="color.text.subtle">None</Text>;
  return (
    <Inline space="space.050" shouldWrap>
      {teams.map((team) => (
        <Tooltip key={team.team} content={teamTooltip(team)}>
          <Lozenge appearance={team.acknowledged ? 'success' : 'moved'}>
            {team.acknowledged ? `${team.team} ✓` : team.team}
          </Lozenge>
        </Tooltip>
      ))}
    </Inline>
  );
};

/** @param {{ team: string, workItem: string | null, acknowledged: boolean, via: string | null }} team */
function teamTooltip(team) {
  const item = team.workItem ? ` (${team.workItem})` : '';
  if (!team.acknowledged) return `${team.team}${item}: waiting for acknowledgement`;
  return `${team.team}${item}: acknowledged${team.via === 'rovo' ? ' in Rovo' : ' in the work item panel'}`;
}

// ---------------------------------------------------------------------------
// Waiting on teams

const Waiting = ({ rows }) => {
  if (rows.length === 0) {
    return <EmptyState width="wide" header="Nobody is waiting" description="Every affected team has acknowledged its breaking changes." />;
  }
  // Ranked horizontal bars, one hue, longest wait first (rows are already in that order).
  const chartData = rows.slice(0, 15).map((row) => ({ who: `${row.team} · ${row.workItem ?? `PR #${row.pullRequest.id}`}`, days: row.waitingDays }));
  const head = {
    cells: [
      { key: 'team', content: 'Team' },
      { key: 'owner', content: 'Owner' },
      { key: 'item', content: 'Work item' },
      { key: 'pr', content: 'Pull request' },
      { key: 'changes', content: 'Breaking changes' },
      { key: 'waiting', content: 'Waiting' },
      { key: 'reminders', content: 'Reminders sent' },
    ],
  };
  const tableRows = rows.map((row) => ({
    key: row.key,
    cells: [
      { key: 'team', content: row.team },
      { key: 'owner', content: <User accountId={row.owner} /> },
      { key: 'item', content: row.workItem ? <WorkItemLink workItem={row.workItem} /> : '—' },
      { key: 'pr', content: <PullRequestLink pullRequest={row.pullRequest} /> },
      { key: 'changes', content: String(row.breakingChanges) },
      { key: 'waiting', content: row.waitingDays === 0 ? 'Since today' : plural(row.waitingDays, 'day') },
      {
        key: 'reminders',
        content: (
          <Tooltip content="After a day of waiting, the owner is @mentioned on the work item once a day, at most 3 times.">
            <Text>{`${row.remindersSent} of ${row.remindersMax}`}</Text>
          </Tooltip>
        ),
      },
    ],
  }));
  return (
    <Stack space="space.300">
      <HorizontalBarChart
        data={chartData}
        xAccessor="days"
        yAccessor="who"
        title="Days waiting for acknowledgement"
        subtitle="Longest wait first. Each bar is a team's migration work item."
        height={Math.min(480, 120 + chartData.length * 40)}
      />
      <DynamicTable caption="Teams that still have to acknowledge" head={head} rows={tableRows} rowsPerPage={ROWS_PER_PAGE} />
    </Stack>
  );
};

// ---------------------------------------------------------------------------
// Dependency map

const DependencyMap = ({ apis }) => {
  const [selected, setSelected] = useState(apis[0]?.id ?? null);
  if (apis.length === 0) {
    return <EmptyState width="wide" header="No APIs registered" description="A Jira administrator registers APIs in Jira settings → Apps → Blast Radius, or adds sample data on its Try it tab." />;
  }
  const api = apis.find((candidate) => candidate.id === selected) ?? apis[0];
  const options = apis.map((candidate) => ({ label: candidate.name, value: candidate.id }));
  const changed = api.operations.filter((operation) => operation.openPullRequests.length > 0);
  const waiting = changed.filter((operation) => operation.openPullRequests.some((pr) => pr.waiting)).length;

  return (
    <Stack space="space.200">
      {apis.length > 1 && (
        <Box xcss={xcss({ maxWidth: '320px' })}>
          <Select
            inputId="api-select"
            aria-label="API"
            options={options}
            value={options.find((option) => option.value === api.id)}
            onChange={(option) => setSelected(option?.value ?? null)}
          />
        </Box>
      )}
      <Text>
        <Strong>{api.name}</Strong>
        {` (${api.repository}): ${plural(api.operations.length, 'operation')} used by ${plural(api.teams.length, 'team')}`}
        {changed.length > 0
          ? `; ${plural(changed.length, 'operation')} changed by an open pull request${
              waiting > 0 ? `, ${waiting} still waiting for a team to acknowledge` : ', all acknowledged'
            }.`
          : '.'}
      </Text>
      {api.operations.length === 0 ? (
        <EmptyState width="wide" header="No team uses this API yet" description="Add the teams that call it in Jira settings → Apps → Blast Radius." />
      ) : (
        <DynamicTable
          caption={`Who uses which operation of ${api.name}`}
          head={dependencyHead(api)}
          rows={api.operations.map((operation) => dependencyRow(api, operation))}
          rowsPerPage={20}
        />
      )}
      {api.truncated && <Text color="color.text.subtle">Showing the most-used operations only.</Text>}
    </Stack>
  );
};

/** One column per team while it fits; otherwise a single "Used by" list. */
function dependencyHead(api) {
  const teamColumns = api.teams.length <= MAX_TEAM_COLUMNS ? api.teams.map((team) => ({ key: `team-${team}`, content: team })) : [{ key: 'used-by', content: 'Used by' }];
  return {
    cells: [
      { key: 'operation', content: 'Operation' },
      { key: 'count', content: 'Teams' },
      ...teamColumns,
      { key: 'open', content: 'Breaking change in open PR' },
    ],
  };
}

function dependencyRow(api, operation) {
  const teamCells =
    api.teams.length <= MAX_TEAM_COLUMNS
      ? api.teams.map((team) => ({
          key: `team-${team}`,
          content: operation.teams.includes(team) ? <Icon glyph="check-circle" label={`${team} uses ${operation.operation}`} /> : '',
        }))
      : [{ key: 'used-by', content: operation.teams.join(', ') }];
  return {
    key: operation.operation,
    cells: [
      { key: 'operation', content: <Text weight="medium">{operation.operation}</Text> },
      { key: 'count', content: String(operation.teams.length) },
      ...teamCells,
      {
        key: 'open',
        // Red while a team using this operation still has to acknowledge; green once all have.
        content:
          operation.openPullRequests.length > 0 ? (
            <Inline space="space.050" shouldWrap>
              {operation.openPullRequests.map((pr) => (
                <Tooltip
                  key={pr.id}
                  content={pr.waiting ? `PR #${pr.id} breaks it; a team still has to acknowledge` : `PR #${pr.id} breaks it; every team using it acknowledged`}
                >
                  <Lozenge appearance={pr.waiting ? 'removed' : 'success'}>{pr.waiting ? `PR #${pr.id} · waiting` : `PR #${pr.id} ✓`}</Lozenge>
                </Tooltip>
              ))}
            </Inline>
          ) : (
            ''
          ),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Activity

const Activity = ({ rows, truncated, now }) => {
  if (rows.length === 0) {
    return <EmptyState width="wide" header="Nothing has happened yet" description="Checks, acknowledgements and reminders will be listed here." />;
  }
  const head = {
    cells: [
      { key: 'when', content: 'When' },
      { key: 'event', content: 'What' },
      { key: 'detail', content: 'Details' },
      { key: 'pr', content: 'Pull request' },
    ],
  };
  const tableRows = rows.map((row) => {
    const event = EVENTS[row.event] ?? { appearance: 'default', label: row.event };
    return {
      key: row.key,
      cells: [
        { key: 'when', content: <When at={row.at} now={now} /> },
        { key: 'event', content: <Lozenge appearance={event.appearance}>{event.label}</Lozenge> },
        { key: 'detail', content: row.detail },
        { key: 'pr', content: <PullRequestLink pullRequest={row.pullRequest} /> },
      ],
    };
  });
  return (
    <Stack space="space.100">
      <DynamicTable caption="Recent Blast Radius activity" head={head} rows={tableRows} rowsPerPage={15} />
      {truncated && <Text color="color.text.subtle">Showing the latest events only.</Text>}
    </Stack>
  );
};

// ---------------------------------------------------------------------------
// Small shared pieces

/**
 * "#3 Require customerId…" linking to Bitbucket, with the repository below.
 * Sample pull requests (admin page → Try it) have no Bitbucket page: plain text.
 */
const PullRequestLink = ({ pullRequest }) => (
  <Stack space="space.0">
    {pullRequest.url ? (
      <Link href={pullRequest.url} openNewTab>
        {`PR #${pullRequest.id}${pullRequest.title ? `: ${pullRequest.title}` : ''}`}
      </Link>
    ) : (
      <Text>{`PR #${pullRequest.id}${pullRequest.title ? `: ${pullRequest.title}` : ''}`}</Text>
    )}
    <Text size="small" color="color.text.subtle">
      {pullRequest.repository}
    </Text>
  </Stack>
);

/** A work item key, linking to it in this Jira site. */
const WorkItemLink = ({ workItem }) => <Link href={`/browse/${encodeURIComponent(workItem)}`}>{workItem}</Link>;

/** "3 days ago", with the exact time in a tooltip. */
const When = ({ at, now }) => (
  <Tooltip content={new Date(at).toLocaleString()}>
    <Text>{age(at, now)}</Text>
  </Tooltip>
);

/**
 * @param {string} iso
 * @param {number} now  ms
 */
function age(iso, now) {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${plural(hours, 'hour')} ago`;
  return `${plural(Math.round(hours / 24), 'day')} ago`;
}

/** @param {number} count @param {string} noun */
function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
