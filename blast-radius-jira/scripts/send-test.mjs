/**
 * Manually send signed test requests to the DEPLOYED web trigger.
 *
 * Usage (from blast-radius-jira):
 *   node --env-file=.env scripts\send-test.mjs
 *
 * .env (local only, never committed) must contain BLAST_TRIGGER_URL and BLAST_SHARED_SECRET.
 * Sends the demo PR's breaking changes twice: once correctly signed (expect 200
 * and a verdict), once with a wrong secret (expect 401). Prints no secrets.
 */
import crypto from 'node:crypto';

const url = process.env.BLAST_TRIGGER_URL;
const secret = process.env.BLAST_SHARED_SECRET;

if (!url || !secret) {
  console.error('Missing BLAST_TRIGGER_URL or BLAST_SHARED_SECRET in .env');
  process.exit(1);
}

/** The same shape the Bitbucket app sends for the demo PR (schemaVersion 1). */
const payload = {
  schemaVersion: 1,
  workspace: '{7bff2d2a-4f70-4b0f-b663-f034cef63341}',
  repository: '{e6c572ff-d533-4e21-a645-1d582cccff70}',
  repositoryName: 'vr-codegeist/payments-api',
  pullRequestId: 999, // a made-up PR number, so the real demo PR's record isn't touched
  pullRequestTitle: 'Manual test from send-test.mjs',
  sourceBranch: 'manual-test',
  sourceCommit: 'a1b2c3d4e5f6',
  destinationBranch: 'main',
  contracts: [{ file: 'openapi.yaml', status: 'modified', breakingChangeCount: 1 }],
  breakingChanges: [
    {
      method: 'POST',
      path: '/refunds',
      kind: 'property_became_required',
      detail: 'Request body: field "currency" is now required',
      contractFile: 'openapi.yaml',
    },
  ],
  totalBreakingChanges: 1,
};

async function send(label, signingSecret) {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = crypto.createHmac('sha256', signingSecret).update(`${timestamp}.${body}`).digest('hex');

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-blast-timestamp': timestamp,
      'x-blast-signature': signature,
    },
    body,
  });
  console.log(`${label}: ${response.status} ${await response.text()}`);
}

await send('Correct secret', secret);
await send('Wrong secret', 'not-the-real-secret');
