import crypto from 'node:crypto';

// Messages older than 5 minutes are rejected, so an old message can't be replayed.
const MAX_AGE_SECONDS = 300;

function getHeader(event, name) {
  const value = event.headers?.[name] ?? event.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function reply(statusCode, data) {
  return {
    statusCode,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(data),
  };
}

function hasValidSignature(body, timestamp, signature, secret) {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  const expectedBytes = Buffer.from(expected, 'utf8');
  const receivedBytes = Buffer.from(signature ?? '', 'utf8');
  return (
    expectedBytes.length === receivedBytes.length &&
    crypto.timingSafeEqual(expectedBytes, receivedBytes)
  );
}

export const handler = async (event) => {
  const secret = process.env.BLAST_SHARED_SECRET;
  if (!secret) {
    console.error('BLAST_SHARED_SECRET is not set');
    return reply(500, { error: 'server_not_configured' });
  }

  const body = event.body ?? '';
  const timestamp = getHeader(event, 'x-blast-timestamp');
  const signature = getHeader(event, 'x-blast-signature');

  const ageSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!timestamp || !Number.isFinite(ageSeconds) || ageSeconds > MAX_AGE_SECONDS) {
    return reply(401, { error: 'stale_or_missing_timestamp' });
  }

  if (!hasValidSignature(body, timestamp, signature, secret)) {
    console.warn('Rejected a request with a bad signature');
    return reply(401, { error: 'bad_signature' });
  }

  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return reply(400, { error: 'invalid_json' });
  }

  console.log('Verified request', {
    repository: payload.repository,
    pullRequestId: payload.pullRequestId,
  });

  // Spike only: a fixed answer. Later this will look up real consumer teams.
  return reply(200, {
    verdict: 'blocked',
    message: `Jira app received PR #${payload.pullRequestId} and verified its signature.`,
    affectedTeams: ['Checkout', 'Ledger'],
  });
};