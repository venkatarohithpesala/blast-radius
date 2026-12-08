/**
 * Blast Radius admin page (Jira settings → Apps → Blast Radius).
 *
 * Four tabs:
 *   1. Bitbucket connection – create the code that pairs a Bitbucket workspace with this site.
 *   2. Registry      – what Blast Radius currently knows: APIs and the teams that use them.
 *   3. Import/export – edit the registry as YAML: Check (validate, preview) then Save.
 *   4. Account IDs   – pick a person to get the account ID the registry needs for "owner".
 *
 * Only UI Kit components from @forge/react are used (no HTML elements), so the
 * page follows Atlassian's design system, light/dark themes and accessibility.
 * All data goes through the resolvers in src/admin.js.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Code,
  DynamicTable,
  EmptyState,
  Inline,
  Label,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  User,
  UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';

/** Show at most this many validation errors at once. */
const MAX_ERRORS_SHOWN = 15;

const App = () => {
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState(null); // the SAVED registry
  const [savedYaml, setSavedYaml] = useState('');
  const [yaml, setYaml] = useState(''); // the text in the editor
  const [checkedYaml, setCheckedYaml] = useState(null); // text that last passed Check
  const [result, setResult] = useState(null); // { appearance, title, errors? }
  const [busy, setBusy] = useState(null); // 'check' | 'save' | null
  const [pickedUser, setPickedUser] = useState(null);

  // Load the saved registry once when the page opens.
  useEffect(() => {
    invoke('loadRegistry')
      .then((response) => {
        if (!response?.ok) throw new Error(response?.errors?.[0] ?? 'Could not load the registry.');
        setSummary(response.summary);
        setSavedYaml(response.yaml);
        setYaml(response.yaml);
      })
      .catch((error) => setResult({ appearance: 'error', title: 'Could not load the registry', errors: [error.message] }))
      .finally(() => setLoading(false));
  }, []);

  const check = async () => {
    setBusy('check');
    setResult(null);
    try {
      const response = await invoke('previewRegistry', { yaml });
      if (response.ok) {
        setCheckedYaml(yaml);
        setResult({
          appearance: 'success',
          title: `Looks good: ${count(response.summary.apis.length, 'API')}, ${count(response.summary.consumers.length, 'team')}. Click Save to use it.`,
        });
      } else {
        setCheckedYaml(null);
        setResult({ appearance: 'error', title: 'Please fix these problems', errors: response.errors });
      }
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy('save');
    setResult(null);
    try {
      const response = await invoke('saveRegistry', { yaml });
      if (response.ok) {
        setSummary(response.summary);
        setSavedYaml(yaml);
        setResult({ appearance: 'success', title: 'Saved. Blast Radius uses the new registry from the next PR check.' });
      } else {
        setResult({ appearance: 'error', title: 'Not saved', errors: response.errors });
      }
      setCheckedYaml(null);
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner label="Loading the registry" />
        <Text>Loading the registry…</Text>
      </Inline>
    );
  }

  const canSave = checkedYaml !== null && checkedYaml === yaml && yaml !== savedYaml;

  return (
    <Stack space="space.300">
      {/* No page heading here: Jira already shows the module title ("Blast Radius") above the page. */}
      <Text>
        The consumer registry tells Blast Radius which teams use which API operations. When a pull request breaks
        an operation, the teams listed here get a migration work item and must acknowledge before the PR passes.
      </Text>

      <Tabs id="blast-radius-admin-tabs">
        <TabList>
          <Tab>Bitbucket connection</Tab>
          <Tab>Registry</Tab>
          <Tab>Import / export</Tab>
          <Tab>Find account IDs</Tab>
        </TabList>

        <TabPanel>
          <Box paddingBlock="space.200">
            <ConnectionTab />
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlock="space.200">
            <RegistryView summary={summary} />
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlock="space.200">
            <Stack space="space.200">
              <Text>
                Edit the registry as YAML, click Check to validate it, then Save. Saving replaces the whole registry.
              </Text>
              <Stack space="space.050">
                <Label labelFor="registry-yaml">Registry (YAML)</Label>
                <TextArea
                  id="registry-yaml"
                  name="registry-yaml"
                  value={yaml}
                  onChange={(event) => setYaml(event.target.value)}
                  isMonospaced
                  minimumRows={18}
                  resize="vertical"
                  spellCheck={false}
                />
              </Stack>
              <ButtonGroup label="Registry actions">
                <Button onClick={check} isDisabled={busy !== null || yaml.trim() === ''}>
                  {busy === 'check' ? 'Checking…' : 'Check'}
                </Button>
                <Button appearance="primary" onClick={save} isDisabled={busy !== null || !canSave}>
                  {busy === 'save' ? 'Saving…' : 'Save'}
                </Button>
                <Button
                  appearance="subtle"
                  onClick={() => {
                    setYaml(savedYaml);
                    setCheckedYaml(null);
                    setResult(null);
                  }}
                  isDisabled={busy !== null || yaml === savedYaml}
                >
                  Undo changes
                </Button>
              </ButtonGroup>
              {result && <ResultMessage result={result} />}
            </Stack>
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlock="space.200">
            <Stack space="space.200">
              <Text>
                The registry identifies each team owner by their Atlassian account ID (names can change). Pick a person
                to see theirs, then copy it into the "owner" field.
              </Text>
              <UserPicker
                label="Person"
                name="account-id-lookup"
                placeholder="Search for a person"
                onChange={(user) => setPickedUser(user ?? null)}
              />
              {pickedUser?.id && (
                <Inline space="space.100" alignBlock="center">
                  <Text>Account ID:</Text>
                  <Code>{pickedUser.id}</Code>
                </Inline>
              )}
            </Stack>
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

/** What each kind of verified message from Bitbucket was, in words. */
const MESSAGE_LABELS = {
  pull_request_check: 'a pull request check',
  pull_request_closed: 'a pull request merged or declined',
  connection_test: 'a connection test',
  other: 'a message',
};

/**
 * Pair a Bitbucket workspace with this site: create a one-time connection
 * code, see whether Bitbucket is really sending signed messages, disconnect.
 * The code is shown once, right after it is created, and never again.
 */
const ConnectionTab = () => {
  const [status, setStatus] = useState(null);
  const [code, setCode] = useState(null); // only right after "Create"
  const [busy, setBusy] = useState(null); // 'create' | 'disconnect' | null
  const [confirm, setConfirm] = useState(null); // 'replace' | 'disconnect' | null
  const [error, setError] = useState(null);

  const call = async (name, kind) => {
    setBusy(kind);
    setError(null);
    setConfirm(null);
    try {
      const response = await invoke(name);
      if (!response?.ok) throw new Error(response?.errors?.[0] ?? 'Something went wrong. Please try again.');
      setStatus(response.status);
      return response;
    } catch (failure) {
      setError(failure.message);
      return null;
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    call('loadConnection', null);
  }, []);

  const create = async () => {
    const response = await call('createConnectionCode', 'create');
    if (response) setCode(response.code);
  };
  const disconnect = async () => {
    setCode(null);
    await call('disconnectBitbucket', 'disconnect');
  };

  if (!status) {
    return error ? (
      <SectionMessage appearance="error" title={error} />
    ) : (
      <Inline space="space.100" alignBlock="center">
        <Spinner label="Loading the connection" />
        <Text>Loading…</Text>
      </Inline>
    );
  }

  const last = status.lastMessage;
  const state = status.code
    ? last
      ? { appearance: 'success', label: 'Connected' }
      : { appearance: 'inprogress', label: 'Waiting for Bitbucket' }
    : status.usingAppVariable
      ? { appearance: 'success', label: "Connected (developer's setup)" }
      : { appearance: 'default', label: 'Not connected' };

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Text>
            <Strong>Status</Strong>
          </Text>
          <Lozenge appearance={state.appearance}>{state.label}</Lozenge>
        </Inline>
        {last && (
          <Text>
            Last message from Bitbucket: {MESSAGE_LABELS[last.type] ?? MESSAGE_LABELS.other}, {timeAgo(last.at)}.
          </Text>
        )}
        {status.code && !last && (
          <Text>A code was created {timeAgo(status.code.createdAt)}. Paste it in Bitbucket to finish connecting.</Text>
        )}
        {!status.code && status.usingAppVariable && (
          <Text>
            This site uses the secret from the app's Forge variables. Create a connection code to give it its own secret.
          </Text>
        )}
      </Stack>

      <Stack space="space.100">
        <Text>Blast Radius for Bitbucket checks pull requests and asks this site which teams are affected. To connect a workspace:</Text>
        <List type="ordered">
          <ListItem>Install Blast Radius for Bitbucket in your Bitbucket workspace.</ListItem>
          <ListItem>
            <Text>
              Click <Strong>Create connection code</Strong> below and copy the code.
            </Text>
          </ListItem>
          <ListItem>
            <Text>
              In Bitbucket, open <Strong>Workspace settings → Blast Radius</Strong> (under Forge apps), paste the code and
              click <Strong>Save and test</Strong>.
            </Text>
          </ListItem>
          <ListItem>
            <Text>
              Turn on the merge check in <Strong>Workspace settings → Custom merge checks</Strong>.
            </Text>
          </ListItem>
        </List>
      </Stack>

      {code && (
        <SectionMessage appearance="success" title="Copy this code now: for security, it is shown only once">
          <Stack space="space.100">
            <Text>Click in the box, press Ctrl+A (⌘A on a Mac), then Ctrl+C (⌘C) to copy it.</Text>
            <TextArea
              id="connection-code"
              name="connection-code"
              value={code}
              isReadOnly
              isMonospaced
              minimumRows={3}
              spellCheck={false}
              aria-label="Connection code"
            />
            <Text>Anyone with this code can send pull request results to this site. Don't share it outside your admins.</Text>
          </Stack>
        </SectionMessage>
      )}

      {confirm === 'replace' && (
        <SectionMessage appearance="warning" title="Create a new code?">
          <Stack space="space.100">
            <Text>
              The current code stops working right away. Bitbucket checks fail until the new code is pasted there.
            </Text>
            <ButtonGroup label="Confirm new code">
              <Button appearance="warning" onClick={create}>
                Create a new code
              </Button>
              <Button appearance="subtle" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
            </ButtonGroup>
          </Stack>
        </SectionMessage>
      )}
      {confirm === 'disconnect' && (
        <SectionMessage appearance="warning" title="Disconnect Bitbucket?">
          <Stack space="space.100">
            <Text>Blast Radius refuses every message from Bitbucket until a new code is created and pasted there.</Text>
            <ButtonGroup label="Confirm disconnect">
              <Button appearance="warning" onClick={disconnect}>
                Disconnect
              </Button>
              <Button appearance="subtle" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
            </ButtonGroup>
          </Stack>
        </SectionMessage>
      )}

      {!confirm && (
        <Inline space="space.100" alignBlock="center">
          {status.code ? (
            <Button onClick={() => setConfirm('replace')} isDisabled={busy !== null}>
              Create a new code
            </Button>
          ) : (
            <LoadingButton appearance="primary" onClick={create} isLoading={busy === 'create'} isDisabled={busy !== null}>
              Create connection code
            </LoadingButton>
          )}
          {status.code && (
            <LoadingButton
              appearance="subtle"
              onClick={() => setConfirm('disconnect')}
              isLoading={busy === 'disconnect'}
              isDisabled={busy !== null}
            >
              Disconnect
            </LoadingButton>
          )}
          <LoadingButton appearance="subtle" onClick={() => call('loadConnection', null)} isDisabled={busy !== null}>
            Refresh status
          </LoadingButton>
        </Inline>
      )}

      {error && <SectionMessage appearance="error" title={error} />}
    </Stack>
  );
};

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
function timeAgo(iso) {
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 60) return 'just now';
  const [value, unit] =
    seconds < 3600 ? [Math.floor(seconds / 60), 'minute'] : seconds < 86400 ? [Math.floor(seconds / 3600), 'hour'] : [Math.floor(seconds / 86400), 'day'];
  return `${value} ${unit}${value === 1 ? '' : 's'} ago`;
}

/** Tables of the saved registry, or an empty state. */
const RegistryView = ({ summary }) => {
  if (!summary || (summary.apis.length === 0 && summary.consumers.length === 0)) {
    return (
      <EmptyState
        header="No registry yet"
        description="Open the Import / export tab, paste your registry YAML, then Check and Save."
      />
    );
  }

  return (
    <Stack space="space.400">
      {/* Each table's caption is shown as its title (and read out by screen readers), so no extra heading. */}
      <DynamicTable
        caption="APIs Blast Radius watches"
        head={{
          cells: [
            { key: 'name', content: 'API' },
            { key: 'repository', content: 'Bitbucket repository' },
            { key: 'file', content: 'Contract file' },
            { key: 'provider', content: 'Provider space' },
            { key: 'consumers', content: 'Consumer teams' },
          ],
        }}
        rows={summary.apis.map((api) => ({
          key: api.id,
          cells: [
            { key: 'name', content: api.name },
            { key: 'repository', content: <Code>{api.repository}</Code> },
            { key: 'file', content: <Code>{api.contractFile}</Code> },
            { key: 'provider', content: <Lozenge>{api.providerProject}</Lozenge> },
            { key: 'consumers', content: String(api.consumerCount) },
          ],
        }))}
      />

      <DynamicTable
        caption="Teams and the operations they use"
        head={{
          cells: [
            { key: 'team', content: 'Team' },
            { key: 'space', content: 'Jira space' },
            { key: 'owner', content: 'Owner (acknowledges)' },
            { key: 'operations', content: 'Operations used' },
          ],
        }}
        rows={summary.consumers.map((consumer) => ({
          key: consumer.id,
          cells: [
            { key: 'team', content: consumer.team },
            { key: 'space', content: <Lozenge>{consumer.project}</Lozenge> },
            { key: 'owner', content: <User accountId={consumer.owner} /> },
            {
              key: 'operations',
              content: (
                <Stack space="space.025">
                  {consumer.operations.map((operation) => (
                    <Code key={operation}>{operation}</Code>
                  ))}
                </Stack>
              ),
            },
          ],
        }))}
      />
    </Stack>
  );
};

/** Success or a list of problems after Check / Save. */
const ResultMessage = ({ result }) => {
  const errors = result.errors ?? [];
  return (
    <SectionMessage appearance={result.appearance} title={result.title}>
      {errors.length > 0 && (
        <List type="unordered">
          {errors.slice(0, MAX_ERRORS_SHOWN).map((error) => (
            <ListItem key={error}>{error}</ListItem>
          ))}
          {errors.length > MAX_ERRORS_SHOWN && <ListItem>…and {errors.length - MAX_ERRORS_SHOWN} more.</ListItem>}
        </List>
      )}
    </SectionMessage>
  );
};

/** "1 team", "2 teams" */
function count(n, noun) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
