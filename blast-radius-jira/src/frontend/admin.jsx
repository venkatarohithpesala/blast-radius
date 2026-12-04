/**
 * Blast Radius admin page (Jira settings → Apps → Blast Radius).
 *
 * Three tabs:
 *   1. Registry      – what Blast Radius currently knows: APIs and the teams that use them.
 *   2. Import/export – edit the registry as YAML: Check (validate, preview) then Save.
 *   3. Account IDs   – pick a person to get the account ID the registry needs for "owner".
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
  Heading,
  Inline,
  Label,
  List,
  ListItem,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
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
      <Stack space="space.100">
        <Heading as="h2">Blast Radius</Heading>
        <Text>
          The consumer registry tells Blast Radius which teams use which API operations. When a pull request breaks
          an operation, the teams listed here get a migration work item and must acknowledge before the PR passes.
        </Text>
      </Stack>

      <Tabs id="blast-radius-admin-tabs">
        <TabList>
          <Tab>Registry</Tab>
          <Tab>Import / export</Tab>
          <Tab>Find account IDs</Tab>
        </TabList>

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
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading as="h3">APIs</Heading>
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
      </Stack>

      <Stack space="space.100">
        <Heading as="h3">Consumer teams</Heading>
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
