/**
 * Blast Radius admin page (Jira settings → Apps → Blast Radius).
 *
 * Five tabs:
 *   1. Try it        – see Blast Radius work in a few minutes with sample data, no
 *                      Bitbucket needed (src/demo/demo-actions.js). It runs the same
 *                      engine as real pull requests and creates real work items.
 *   2. Bitbucket connection – create the code that pairs a Bitbucket workspace with this site.
 *   3. Registry      – what Blast Radius currently knows: APIs and the teams that use them.
 *   4. Import/export – edit the registry as YAML: Check (validate, preview) then Save.
 *   5. Account IDs   – pick a person to get the account ID the registry needs for "owner".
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
  HelperMessage,
  Inline,
  Label,
  Link,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Select,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  User,
  UserPicker,
  xcss,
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
  const [tab, setTab] = useState(0);
  const [busy, setBusy] = useState(null); // 'check' | 'save' | null
  const [pickedUser, setPickedUser] = useState(null);

  /** Read the saved registry (on open, and after the Try it tab changes it). */
  const reloadRegistry = () =>
    invoke('loadRegistry')
      .then((response) => {
        if (!response?.ok) throw new Error(response?.errors?.[0] ?? 'Could not load the registry.');
        setSummary(response.summary);
        setSavedYaml(response.yaml);
        setYaml(response.yaml);
        setCheckedYaml(null);
      })
      .catch((error) => setResult({ appearance: 'error', title: 'Could not load the registry', errors: [error.message] }))
      .finally(() => setLoading(false));

  // Load the saved registry once when the page opens.
  useEffect(() => {
    reloadRegistry();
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

      <Tabs id="blast-radius-admin-tabs" selected={tab} onChange={(index) => setTab(index)}>
        <TabList>
          <Tab>Try it</Tab>
          <Tab>Bitbucket connection</Tab>
          <Tab>Registry</Tab>
          <Tab>Import / export</Tab>
          <Tab>Find account IDs</Tab>
        </TabList>

        <TabPanel>
          <Box paddingBlock="space.200">
            {/* When the sample changes the registry, refresh the Registry tab too. */}
            <TryItTab onRegistryChanged={reloadRegistry} />
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlock="space.200">
            <ConnectionTab />
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlock="space.200">
            {/* The Import / export tab (index 3) is where the registry is edited. */}
            <RegistryView summary={summary} onEdit={() => setTab(3)} />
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

// ---------------------------------------------------------------------------
// Try it: sample data, no Bitbucket needed

/** Status of a sample pull request, as a coloured label. */
function pullRequestStatus(pr) {
  if (pr.state === 'merged') {
    return pr.mergedBeforeAcknowledgement.length > 0
      ? { appearance: 'removed', label: 'Merged before sign-off' }
      : { appearance: 'success', label: 'Merged' };
  }
  if (pr.state === 'declined') return { appearance: 'default', label: 'Declined' };
  return pr.verdict === 'blocked' ? { appearance: 'removed', label: 'Blocked' } : { appearance: 'success', label: 'Ready to merge' };
}

/** A work item key that opens the work item. */
const WorkItemLink = ({ workItem }) =>
  workItem ? <Link href={`/browse/${encodeURIComponent(workItem)}`}>{workItem}</Link> : <Text>(being created)</Text>;

/**
 * The "Try it" tab. Steps:
 *   1. add the sample data in a space the admin picks;
 *   2. pick or write a change to the sample contract, check it, open a sample PR;
 *   3. acknowledge in the work items (or Rovo), watch the PR pass, merge it;
 *   4. reset.
 * Every result shown comes from the backend running the real engine.
 */
const TryItTab = ({ onRegistryChanged }) => {
  const [status, setStatus] = useState(null);
  const [spaces, setSpaces] = useState(null);
  const [pickedSpace, setPickedSpace] = useState(null);
  const [changingSpace, setChangingSpace] = useState(false);
  const [editId, setEditId] = useState(null);
  const [contract, setContract] = useState('');
  const [title, setTitle] = useState('');
  const [preview, setPreview] = useState(null);
  const [opened, setOpened] = useState(null); // result of the last "Open sample pull request"
  const [notice, setNotice] = useState(null); // { appearance, title, text? }
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(null); // which button is working
  const [error, setError] = useState(null);

  /** Call a resolver; show its error message if it refuses. Returns the response or null. */
  const call = async (name, payload, kind) => {
    setBusy(kind ?? name);
    setError(null);
    try {
      const response = await invoke(name, payload);
      if (!response?.ok) {
        setError(response?.errors?.[0] ?? 'Something went wrong. Please try again.');
        return null;
      }
      return response;
    } catch {
      setError('Something went wrong. Please try again, or check the app logs.');
      return null;
    } finally {
      setBusy(null);
    }
  };

  const refresh = async (kind = 'refresh') => {
    const response = await call('loadDemo', undefined, kind);
    if (response) {
      setStatus(response);
      setContract((current) => current || response.sampleContract);
    }
    return response;
  };

  const loadSpaces = async () => {
    const response = await call('listDemoSpaces', undefined, 'spaces');
    if (response) {
      setSpaces(response.spaces);
      if (response.spaces.length > 0) setPickedSpace((current) => current ?? response.spaces[0].key);
    }
  };

  useEffect(() => {
    refresh('load').then((response) => {
      if (response && !response.space) loadSpaces();
    });
  }, []);

  if (!status) {
    return error ? (
      <SectionMessage appearance="error" title={error} />
    ) : (
      <Inline space="space.100" alignBlock="center">
        <Spinner label="Loading the sample" />
        <Text>Loading…</Text>
      </Inline>
    );
  }

  const ready = Boolean(status.space);
  const chosenEdit = status.edits.find((edit) => edit.id === editId) ?? null;
  const spaceOptions = (spaces ?? []).map((space) => ({ label: `${space.name} (${space.key})`, value: space.key }));

  const setUp = async () => {
    const response = await call('setUpDemo', { projectKey: pickedSpace }, 'setUp');
    if (response) {
      setChangingSpace(false);
      setNotice(null);
      await refresh();
      onRegistryChanged();
    }
  };

  const chooseEdit = (edit) => {
    setEditId(edit.id);
    setContract(edit.contract);
    setTitle(edit.title);
    setPreview(null);
    setOpened(null);
  };

  const startOver = () => {
    setEditId(null);
    setContract(status.sampleContract);
    setTitle('');
    setPreview(null);
    setOpened(null);
  };

  const check = async () => {
    setOpened(null);
    const response = await call('previewDemo', { contract }, 'preview');
    setPreview(response);
  };

  const open = async () => {
    setPreview(null);
    const response = await call('openDemoPullRequest', { contract, title }, 'open');
    if (response) {
      setOpened(response);
      await refresh();
    }
  };

  const close = async (pullRequestId, state) => {
    const response = await call('closeDemoPullRequest', { pullRequestId, state }, `${state}-${pullRequestId}`);
    if (response) await refresh();
  };

  const reset = async () => {
    setConfirmReset(false);
    const response = await call('resetDemo', undefined, 'reset');
    if (response) {
      const kept = response.workItemsKept;
      setNotice({
        appearance: 'success',
        title: 'The sample was removed from Blast Radius.',
        text:
          kept.length > 0
            ? `Its ${count(kept.length, 'work item')} stay in Jira (${kept.join(', ')}); delete them there if you like.`
            : undefined,
      });
      setOpened(null);
      setPreview(null);
      startOver();
      await refresh();
      onRegistryChanged();
      loadSpaces();
    }
  };

  return (
    <Stack space="space.400">
      <SectionMessage appearance="information" title="See Blast Radius work in a few minutes">
        <Text>
          No Bitbucket needed. This adds a sample Payments API and two sample teams, then runs the same check a real pull
          request runs: real breaking-change detection on the contract you edit, and real Jira work items for the teams
          it affects. Reset removes the sample again.
        </Text>
      </SectionMessage>

      {/* Step 1 */}
      <Stack space="space.150">
        <Heading size="small">1. Add the sample data</Heading>
        {ready && !changingSpace ? (
          <Stack space="space.100">
            <Inline space="space.100" alignBlock="center">
              <Lozenge appearance="success">Ready</Lozenge>
              <Text>
                The sample is in space <Strong>{status.space}</Strong>. You own both sample teams, Checkout (sample) and
                Ledger (sample), so you can acknowledge for either.
              </Text>
            </Inline>
            <Inline space="space.100">
              <Button
                appearance="subtle"
                onClick={() => {
                  setChangingSpace(true);
                  if (!spaces) loadSpaces();
                }}
                isDisabled={busy !== null}
              >
                Use another space
              </Button>
            </Inline>
          </Stack>
        ) : (
          <Stack space="space.100">
            <Text>
              Pick the space for the sample work items. The two sample teams both work there, and you own both, so you
              can acknowledge for either.
            </Text>
            {spaces === null ? (
              <Inline space="space.100" alignBlock="center">
                <Spinner label="Loading spaces" />
                <Text>Loading spaces…</Text>
              </Inline>
            ) : spaces.length === 0 ? (
              <SectionMessage appearance="warning" title="No space found for the sample work items">
                <Text>
                  Blast Radius found no software or business space where it can create work items. Create a space, then
                  come back to this tab.
                </Text>
              </SectionMessage>
            ) : (
              <Stack space="space.100">
                <Box xcss={xcss({ maxWidth: '360px' })}>
                  <Label labelFor="sample-space">Space</Label>
                  <Select
                    inputId="sample-space"
                    options={spaceOptions}
                    value={spaceOptions.find((option) => option.value === pickedSpace) ?? null}
                    onChange={(option) => setPickedSpace(option?.value ?? null)}
                  />
                  <HelperMessage>Any space works. Pick a test space if you have one.</HelperMessage>
                </Box>
                <Inline space="space.100">
                  <LoadingButton
                    appearance="primary"
                    onClick={setUp}
                    isLoading={busy === 'setUp'}
                    isDisabled={busy !== null || !pickedSpace}
                  >
                    {ready ? 'Move the sample here' : 'Add sample data'}
                  </LoadingButton>
                  {ready && (
                    <Button appearance="subtle" onClick={() => setChangingSpace(false)} isDisabled={busy !== null}>
                      Cancel
                    </Button>
                  )}
                </Inline>
              </Stack>
            )}
          </Stack>
        )}
      </Stack>

      {/* Step 2 */}
      {ready && (
        <Stack space="space.150">
          <Heading size="small">2. Change the API</Heading>
          <Text>
            Pick a ready-made change, or edit the contract yourself. Check change shows what would break, for whom.
            Open sample pull request runs the full check and creates the work items.
          </Text>
          <Inline space="space.100" shouldWrap>
            {status.edits.map((edit) => (
              <Button
                key={edit.id}
                appearance={edit.id === editId ? 'primary' : 'default'}
                onClick={() => chooseEdit(edit)}
                isDisabled={busy !== null}
              >
                {edit.label}
              </Button>
            ))}
          </Inline>
          {chosenEdit && <Text>{chosenEdit.description}</Text>}
          <Stack space="space.050">
            <Label labelFor="sample-title">Pull request title</Label>
            <Textfield
              id="sample-title"
              name="sample-title"
              value={title}
              placeholder="Change the sample Payments API"
              maxLength={120}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="sample-contract">Payments API contract (OpenAPI, openapi.yaml)</Label>
            <TextArea
              id="sample-contract"
              name="sample-contract"
              value={contract}
              onChange={(event) => {
                setContract(event.target.value);
                setPreview(null);
              }}
              isMonospaced
              minimumRows={16}
              resize="vertical"
              spellCheck={false}
            />
          </Stack>
          <Inline space="space.100" alignBlock="center">
            <LoadingButton onClick={check} isLoading={busy === 'preview'} isDisabled={busy !== null || contract.trim() === ''}>
              Check change
            </LoadingButton>
            <LoadingButton
              appearance="primary"
              onClick={open}
              isLoading={busy === 'open'}
              isDisabled={busy !== null || contract.trim() === ''}
            >
              Open sample pull request
            </LoadingButton>
            <Button appearance="subtle" onClick={startOver} isDisabled={busy !== null || (contract === status.sampleContract && !editId)}>
              Start over
            </Button>
          </Inline>
          {busy === 'open' && <Text>Running the check and creating work items. This takes a few seconds…</Text>}

          {preview && <PreviewMessage preview={preview} />}
          {opened && <OpenedMessage opened={opened} />}
        </Stack>
      )}

      {/* Step 3 */}
      {ready && status.pullRequests.length > 0 && (
        <Stack space="space.150">
          <Heading size="small">3. Acknowledge, then merge</Heading>
          <Text>
            Open a team's work item and click Acknowledge in the Blast Radius panel or, if your site has Rovo, ask the Blast
            Radius agent, for example "Acknowledge {status.pullRequests[0].teams[0]?.workItem ?? 'KAN-2'}". Then click Refresh. When every
            team has acknowledged, the pull request is ready to merge.
          </Text>
          <DynamicTable
            caption="Sample pull requests"
            head={{
              cells: [
                { key: 'pr', content: 'Pull request' },
                { key: 'status', content: 'Check' },
                { key: 'teams', content: 'Affected teams' },
                { key: 'actions', content: 'Actions' },
              ],
            }}
            rows={status.pullRequests.map((pr) => {
              const prStatus = pullRequestStatus(pr);
              return {
                key: String(pr.id),
                cells: [
                  {
                    key: 'pr',
                    content: (
                      <Stack space="space.050">
                        <Text>{`PR #${pr.id}: ${pr.title}`}</Text>
                        {pr.providerWorkItem && (
                          <Inline space="space.050" alignBlock="center">
                            <Text size="small">API change:</Text>
                            <WorkItemLink workItem={pr.providerWorkItem} />
                          </Inline>
                        )}
                      </Stack>
                    ),
                  },
                  { key: 'status', content: <Lozenge appearance={prStatus.appearance}>{prStatus.label}</Lozenge> },
                  {
                    key: 'teams',
                    content: (
                      <Stack space="space.050">
                        {pr.teams.map((team) => (
                          <Inline key={team.team} space="space.075" alignBlock="center" shouldWrap>
                            <Text>{team.team}</Text>
                            <WorkItemLink workItem={team.workItem} />
                            <Lozenge appearance={team.acknowledged ? 'success' : 'moved'}>
                              {team.acknowledged ? 'Acknowledged' : 'Waiting'}
                            </Lozenge>
                          </Inline>
                        ))}
                      </Stack>
                    ),
                  },
                  {
                    key: 'actions',
                    content:
                      pr.state === 'open' ? (
                        <Inline space="space.050">
                          <LoadingButton
                            appearance={pr.verdict === 'passed' ? 'primary' : 'default'}
                            onClick={() => close(pr.id, 'merged')}
                            isLoading={busy === `merged-${pr.id}`}
                            isDisabled={busy !== null}
                          >
                            Merge
                          </LoadingButton>
                          <LoadingButton
                            appearance="subtle"
                            onClick={() => close(pr.id, 'declined')}
                            isLoading={busy === `declined-${pr.id}`}
                            isDisabled={busy !== null}
                          >
                            Decline
                          </LoadingButton>
                        </Inline>
                      ) : (
                        <Text>—</Text>
                      ),
                  },
                ],
              };
            })}
          />
          <Text size="small">
            Merging before every team acknowledges is allowed here so you can see what happens: Blast Radius records it and
            warns the teams that were skipped. In Bitbucket, the merge check blocks it.
          </Text>
          <Inline space="space.100">
            <LoadingButton appearance="subtle" onClick={() => refresh()} isLoading={busy === 'refresh'} isDisabled={busy !== null}>
              Refresh
            </LoadingButton>
          </Inline>
          <Text>
            Also try the Blast Radius dashboard (Apps menu) and, if your site has Rovo, the Blast Radius agent, for example
            "Who uses GET /refunds/{'{refundId}'}?"
          </Text>
        </Stack>
      )}

      {/* Step 4 */}
      {(ready || status.pullRequests.length > 0) && (
        <Stack space="space.150">
          <Heading size="small">{status.pullRequests.length > 0 ? '4. Reset' : 'Reset'}</Heading>
          {confirmReset ? (
            <SectionMessage appearance="warning" title="Remove the sample?">
              <Stack space="space.100">
                <Text>
                  This removes the sample API, the two sample teams and the sample pull requests from Blast Radius. Your own
                  registry entries are not changed. Work items already created stay in Jira.
                </Text>
                <Inline space="space.100">
                  <Button appearance="warning" onClick={reset}>
                    Remove the sample
                  </Button>
                  <Button appearance="subtle" onClick={() => setConfirmReset(false)}>
                    Cancel
                  </Button>
                </Inline>
              </Stack>
            </SectionMessage>
          ) : (
            <Inline space="space.100">
              <LoadingButton onClick={() => setConfirmReset(true)} isLoading={busy === 'reset'} isDisabled={busy !== null}>
                Reset sample
              </LoadingButton>
            </Inline>
          )}
        </Stack>
      )}

      {notice && (
        <SectionMessage appearance={notice.appearance} title={notice.title}>
          {notice.text && <Text>{notice.text}</Text>}
        </SectionMessage>
      )}
      {error && <SectionMessage appearance="error" title={error} />}
    </Stack>
  );
};

/** What "Check change" found: the breaking changes and the teams they hit. */
const PreviewMessage = ({ preview }) => {
  const breaking = preview.totalBreakingChanges > 0;
  const blocks = breaking && preview.affectedTeams.length > 0;
  return (
    <SectionMessage
      appearance={blocks ? 'warning' : 'success'}
      title={breaking ? `${count(preview.totalBreakingChanges, 'breaking change')} found` : 'No breaking changes'}
    >
      <Stack space="space.100">
        <Text>{preview.verdictPreview}</Text>
        {breaking && (
          <List type="unordered">
            {preview.breakingChanges.slice(0, MAX_ERRORS_SHOWN).map((change) => (
              <ListItem key={`${change.operation}|${change.kind}|${change.detail}`}>
                <Text>
                  <Code>{change.operation}</Code> {change.detail}
                </Text>
              </ListItem>
            ))}
          </List>
        )}
      </Stack>
    </SectionMessage>
  );
};

/** The result of opening a sample pull request: what the merge check would say. */
const OpenedMessage = ({ opened }) => {
  const pr = opened.pullRequest;
  if (opened.verdict === 'passed') {
    return (
      <SectionMessage appearance="success" title="Check passed">
        <Text>{opened.message}</Text>
      </SectionMessage>
    );
  }
  return (
    <SectionMessage appearance="warning" title={`Sample PR #${pr.id} is blocked by the merge check`}>
      <Stack space="space.100">
        <Text>{opened.message}</Text>
        <List type="unordered">
          {pr.teams.map((team) => (
            <ListItem key={team.team}>
              <Inline space="space.075" alignBlock="center">
                <Text>{team.team}: migration work item</Text>
                <WorkItemLink workItem={team.workItem} />
              </Inline>
            </ListItem>
          ))}
        </List>
        <Text>Next: acknowledge for each team (step 3 below).</Text>
      </Stack>
    </SectionMessage>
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
const RegistryView = ({ summary, onEdit }) => {
  const editButton = (
    <Button appearance="primary" onClick={onEdit}>
      Edit registry
    </Button>
  );
  if (!summary || (summary.apis.length === 0 && summary.consumers.length === 0)) {
    return (
      <EmptyState
        header="No registry yet"
        description="Add your APIs and the teams that use them as YAML, then Check and Save."
        primaryAction={editButton}
      />
    );
  }

  return (
    <Stack space="space.400">
      <Inline spread="space-between" alignBlock="center" space="space.200">
        <Text>This is the saved registry. Edit it as YAML on the Import / export tab.</Text>
        {editButton}
      </Inline>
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
