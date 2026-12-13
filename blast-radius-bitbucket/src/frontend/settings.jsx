/**
 * Blast Radius workspace settings page
 * (Bitbucket, then Workspace settings, then Forge apps, then Blast Radius).
 *
 * One job: connect this workspace to the Jira site where Blast Radius keeps
 * its registry. The Jira admin creates a connection code; a workspace admin
 * pastes it here. The code is tested against Jira BEFORE it is saved.
 *
 * Only UI Kit components from @forge/react are used, so the page follows
 * Atlassian's design system, light/dark themes and accessibility.
 * All data goes through the resolvers in src/settings.js. The code is sent
 * to the server once and never shown again.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  Heading,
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
  Text,
  TextArea,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [view, setView] = useState(null); // { connected, savedAt, usingAppVariables }
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(null); // 'save' | 'test' | 'disconnect' | null
  const [result, setResult] = useState(null); // { appearance, title, apis? }
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  useEffect(() => {
    invoke('load')
      .then((response) => {
        if (!response?.ok) throw new Error(response?.error ?? 'Could not load the settings.');
        setView(response.view);
      })
      .catch((error) => setResult({ appearance: 'error', title: error.message }));
  }, []);

  /** Run a resolver, show its answer, and keep the status up to date. */
  const run = async (name, payload) => {
    setBusy(name);
    setResult(null);
    try {
      const response = await invoke(name, payload);
      if (response?.view) setView(response.view);
      return response;
    } catch {
      setResult({ appearance: 'error', title: 'Something went wrong. Please try again.' });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    const response = await run('save', { code });
    if (!response) return;
    if (response.ok) {
      setCode(''); // never keep the secret on screen
      setResult({ appearance: 'success', title: response.message });
    } else {
      setResult({ appearance: 'error', title: response.error });
    }
  };

  const test = async () => {
    const response = await run('test');
    if (!response) return;
    setResult(response.ok ? { appearance: 'success', title: response.message } : { appearance: 'error', title: response.error });
  };

  const disconnect = async () => {
    setConfirmDisconnect(false);
    const response = await run('disconnect');
    if (response?.ok) {
      setResult({
        appearance: 'information',
        title: 'Disconnected. Pull requests that break an API now fail until a new code is pasted.',
      });
    }
  };

  if (!view && !result) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner label="Loading the settings" />
        <Text>Loading…</Text>
      </Inline>
    );
  }

  const connected = Boolean(view?.connected);

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Heading size="medium">Connection to Jira</Heading>
          <Lozenge appearance={connected ? 'success' : 'default'}>{connected ? 'Connected' : 'Not connected'}</Lozenge>
        </Inline>
        <Text>
          Blast Radius checks pull requests for breaking API changes. To know which teams use each API, it asks the
          Blast Radius app in your Jira site. Connect the two once, here.
        </Text>
        {view?.savedAt && <Text>Connected on {new Date(view.savedAt).toLocaleString()}.</Text>}
        {view?.usingAppVariables && (
          <SectionMessage appearance="information" title="Using the app's built-in connection">
            <Text>
              This workspace uses the connection set by the app's developer. Paste a code below to connect it to your own
              Jira site instead.
            </Text>
          </SectionMessage>
        )}
      </Stack>

      <Stack space="space.100">
        <Heading size="small">{connected ? 'Connect to a different Jira site' : 'Connect'}</Heading>
        <List type="ordered">
          <ListItem>
            <Text>
              In Jira, open <Strong>Settings → Apps → Blast Radius</Strong>, then the <Strong>Bitbucket connection</Strong> tab.
            </Text>
          </ListItem>
          <ListItem>
            <Text>
              Click <Strong>Create connection code</Strong> and copy it.
            </Text>
          </ListItem>
          <ListItem>
            <Text>
              Paste it below and click <Strong>Save and test</Strong>. Blast Radius checks it with Jira before saving.
            </Text>
          </ListItem>
        </List>
        <Stack space="space.050">
          <Label labelFor="connection-code">Connection code</Label>
          <TextArea
            id="connection-code"
            name="connection-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="blast1.…"
            isMonospaced
            minimumRows={3}
            spellCheck={false}
          />
        </Stack>
        <Inline space="space.100" alignBlock="center">
          <LoadingButton appearance="primary" onClick={save} isLoading={busy === 'save'} isDisabled={busy !== null || code.trim() === ''}>
            Save and test
          </LoadingButton>
          {connected && (
            <LoadingButton onClick={test} isLoading={busy === 'test'} isDisabled={busy !== null}>
              Test connection
            </LoadingButton>
          )}
          {connected && !view?.usingAppVariables && !confirmDisconnect && (
            <Button appearance="subtle" onClick={() => setConfirmDisconnect(true)} isDisabled={busy !== null}>
              Disconnect
            </Button>
          )}
        </Inline>
      </Stack>

      {confirmDisconnect && (
        <SectionMessage appearance="warning" title="Disconnect this workspace from Jira?">
          <Stack space="space.100">
            <Text>Pull requests that break an API will fail until a new connection code is pasted.</Text>
            <ButtonGroup label="Confirm disconnect">
              <LoadingButton appearance="warning" onClick={disconnect} isLoading={busy === 'disconnect'}>
                Disconnect
              </LoadingButton>
              <Button appearance="subtle" onClick={() => setConfirmDisconnect(false)}>
                Cancel
              </Button>
            </ButtonGroup>
          </Stack>
        </SectionMessage>
      )}

      {result && (
        <SectionMessage appearance={result.appearance} title={result.title}>
          {result.appearance === 'success' && (
            <Text>
              Next, turn on the check in each repository: <Strong>Repository settings → Custom merge checks → Add check</Strong>{' '}
              → Blast Radius. On Bitbucket Premium you can add it for the whole workspace instead, and make it Required.
            </Text>
          )}
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
