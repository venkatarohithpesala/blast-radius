import crypto from 'node:crypto';
import { fetch } from '@forge/api';

function sign(body, timestamp, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
}

export const run = async (event) => {
  // Logged so we can see exactly what Bitbucket sends us (no secrets in here).
  console.log('Merge check event', JSON.stringify(event));

  const url = process.env.BLAST_TRIGGER_URL;
  const secret = process.env.BLAST_SHARED_SECRET;

  if (!url || !secret) {
    console.error('BLAST_TRIGGER_URL or BLAST_SHARED_SECRET is not set');
    return {
      success: false,
      message: 'Blast Radius is not set up yet. Ask an admin to configure it.',
    };
  }

  const body = JSON.stringify({
    repository: event.repository?.uuid ?? 'unknown',
    pullRequestId: event.pullrequest?.id,
  });
  const timestamp = Math.floor(Date.now() / 1000).toString();

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-blast-timestamp': timestamp,
        'x-blast-signature': sign(body, timestamp, secret),
      },
      body,
    });
    const text = await response.text();

    if (!response.ok) {
      console.error('Jira app returned an error', response.status, text);
      return {
        success: false,
        message: `Blast Radius could not check this change (Jira replied ${response.status}).`,
      };
    }

    const result = JSON.parse(text);
    const teams = Array.isArray(result.affectedTeams)
      ? result.affectedTeams.join(', ')
      : 'none';

    if (result.verdict === 'blocked') {
      return { success: false, message: `${result.message} Affected teams: ${teams}.` };
    }
    return { success: true, message: result.message ?? 'No breaking changes found.' };
  } catch (error) {
    console.error('Could not reach the Jira app', error);
    return {
      success: false,
      message: 'Blast Radius could not reach Jira. Please re-run the check.',
    };
  }
};