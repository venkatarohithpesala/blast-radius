import crypto from 'node:crypto';

const url = process.env.BLAST_TRIGGER_URL;
const secret = process.env.BLAST_SHARED_SECRET;

if (!url || !secret) {
  console.error('Missing BLAST_TRIGGER_URL or BLAST_SHARED_SECRET in .env');
  process.exit(1);
}

async function send(label, signingSecret) {
  const body = JSON.stringify({
    repository: 'vr-codegeist/payments-api',
    pullRequestId: 1,
  });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = crypto
    .createHmac('sha256', signingSecret)
    .update(`${timestamp}.${body}`)
    .digest('hex');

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