'use strict';

// Minimal Microsoft Graph mail client for one mailbox, signed in as the app
// (client credentials). Uses the same app registration as routes/sharepoint.js.

const GRAPH = 'https://graph.microsoft.com/v1.0';

class GraphMailError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'GraphMailError';
    this.status = status;
    this.code = code;
  }
}

function createGraphMailClient(options = {}) {
  const tenantId = options.tenantId || process.env.SHAREPOINT_TENANT_ID;
  const clientId = options.clientId || process.env.SHAREPOINT_CLIENT_ID;
  const clientSecret = options.clientSecret || process.env.SHAREPOINT_CLIENT_SECRET;
  const mailbox = options.mailbox;
  const fetchImpl = options.fetch || fetch;

  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('SHAREPOINT_TENANT_ID, SHAREPOINT_CLIENT_ID and SHAREPOINT_CLIENT_SECRET must be set.');
  }
  if (!mailbox) {
    throw new Error('A mailbox address is required.');
  }

  const base = `${GRAPH}/users/${encodeURIComponent(mailbox)}`;
  let token = null;
  let tokenExpiresAt = 0;

  async function getToken() {
    if (token && Date.now() < tokenExpiresAt - 60000) {
      return token;
    }

    const response = await fetchImpl(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials'
      })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new GraphMailError(
        `Graph sign-in failed (${response.status}): ${payload.error_description || payload.error || 'unknown error'}`,
        response.status,
        payload.error
      );
    }

    token = payload.access_token;
    tokenExpiresAt = Date.now() + (Number(payload.expires_in) || 3600) * 1000;
    return token;
  }

  async function request(method, url, { body, raw = false } = {}) {
    const response = await fetchImpl(url.startsWith('http') ? url : `${base}${url}`, {
      method,
      headers: {
        Authorization: `Bearer ${await getToken()}`,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      const error = payload.error || {};
      throw new GraphMailError(
        `Graph ${method} failed (${response.status}): ${error.message || error.code || 'unknown error'}`,
        response.status,
        error.code
      );
    }

    if (raw) {
      return Buffer.from(await response.arrayBuffer());
    }
    if (response.status === 202 || response.status === 204) {
      return null;
    }
    return response.json();
  }

  function quote(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
  }

  // Inbox messages with attachments from one sender, oldest first.
  // options.since (ISO date-time): only messages received at or after it.
  // options.unreadOnly: leave out messages already marked as read.
  async function listFrom(sender, options = {}) {
    const limit = options.limit || 25;
    let filter = `hasAttachments eq true and from/emailAddress/address eq ${quote(sender)}`;
    if (options.unreadOnly) {
      filter = `isRead eq false and ${filter}`;
    }
    if (options.since) {
      filter += ` and receivedDateTime ge ${new Date(options.since).toISOString()}`;
    }
    const query = new URLSearchParams({
      $filter: filter,
      $select: 'id,internetMessageId,subject,from,receivedDateTime',
      $top: String(limit)
    });
    const result = await request('GET', `/mailFolders/inbox/messages?${query}`);
    return (result.value || []).sort((a, b) => String(a.receivedDateTime).localeCompare(String(b.receivedDateTime)));
  }

  async function getHeaders(messageId) {
    const result = await request('GET', `/messages/${messageId}?$select=internetMessageHeaders`);
    return result.internetMessageHeaders || [];
  }

  async function listAttachments(messageId) {
    const result = await request('GET', `/messages/${messageId}/attachments?$select=id,name,size,contentType,isInline`);
    return result.value || [];
  }

  async function downloadAttachment(messageId, attachmentId) {
    return request('GET', `/messages/${messageId}/attachments/${attachmentId}/$value`, { raw: true });
  }

  const folderIds = new Map();

  // Returns the id of a top-level mail folder, creating it when missing.
  async function ensureFolder(displayName) {
    if (folderIds.has(displayName)) {
      return folderIds.get(displayName);
    }

    const query = new URLSearchParams({ $filter: `displayName eq ${quote(displayName)}`, $select: 'id,displayName' });
    const found = await request('GET', `/mailFolders?${query}`);
    let id = found.value && found.value[0] && found.value[0].id;
    if (!id) {
      const created = await request('POST', '/mailFolders', { body: { displayName } });
      id = created.id;
    }

    folderIds.set(displayName, id);
    return id;
  }

  async function moveMessage(messageId, folderName) {
    const destinationId = await ensureFolder(folderName);
    // Mark it read first: a moved message gets a new id.
    await request('PATCH', `/messages/${messageId}`, { body: { isRead: true } });
    return request('POST', `/messages/${messageId}/move`, { body: { destinationId } });
  }

  async function sendMail({ to, subject, text }) {
    const recipients = (Array.isArray(to) ? to : [to]).map((address) => ({ emailAddress: { address } }));
    await request('POST', '/sendMail', {
      body: {
        message: {
          subject,
          body: { contentType: 'Text', content: text },
          toRecipients: recipients
        },
        saveToSentItems: true
      }
    });
  }

  async function getInboxSummary() {
    return request('GET', '/mailFolders/inbox?$select=displayName,totalItemCount,unreadItemCount');
  }

  return {
    mailbox,
    listFrom,
    getHeaders,
    listAttachments,
    downloadAttachment,
    ensureFolder,
    moveMessage,
    sendMail,
    getInboxSummary
  };
}

module.exports = { createGraphMailClient, GraphMailError };
