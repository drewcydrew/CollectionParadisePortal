# Support Requests API

The application exposes authenticated `POST /api/support-tickets` and optional
anonymous `POST /api/support-tickets/anonymous` endpoints that send requests to a
Teams channel through a server-side Workflows webhook. Support logging is not
currently displayed in My Account. There is no ticket database, history,
attachment upload, resolution tracking, or automatic email acknowledgement.

The card contains the subject, message, and time. The `includeContactDetails` API
field controls whether Email (when available) and Tenant are included. No reporter
name, Firebase UID, or reference is sent to Teams or returned to API callers.

## Environment

| Variable                          | Required                | Value                                                                                            |
| --------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------ |
| `TEAMS_SUPPORT_WEBHOOK_URL`       | Yes, to enable delivery | Complete generated HTTPS workflow URL, including query parameters. Store as a deployment secret. |
| `TEAMS_SUPPORT_TIMEOUT_MS`        | No                      | Webhook timeout in milliseconds. Default `10000`; integer from `1000` through `30000`.           |
| `TENANT_ID` / `DEFAULT_TENANT_ID` | Existing configuration  | Reused application tenant identity; not a Microsoft Entra tenant GUID.                           |

Missing/invalid support configuration returns HTTP 503 without affecting other app
features. Restart or redeploy after changing environment variables. Never place
the webhook URL in public files, browser storage, screenshots, or source control.
No Teams team/channel IDs, Graph credentials, Microsoft client secret, or new
database migration are required for the recommended setup.

## Teams Workflow Setup

1. Allow the Workflows app in the Teams admin center and confirm Power Automate
   environment/DLP policies permit the webhook and Teams posting action. The
   built-in Teams webhook templates/trigger do not require a premium licence;
   the owner still needs appropriate Teams/Power Automate access. Additional
   premium actions can change licensing requirements.
2. In the destination channel, open Workflows and create **Send webhook alerts to
   a channel**, or build a flow with **When a Teams webhook request is received**.
   Use Workflows rather than a new legacy Microsoft 365 connector integration.
3. Set trigger authentication to **Anyone**. Possession of the secret URL grants
   webhook access; the authenticated endpoint requires a Firebase-backed tenant
   session, while the optional anonymous endpoint is public and rate-limited. Do
   not send an Authorization header for this trigger setting.
4. Configure **Post card in a chat or channel** with the destination Team and
   Channel and a connected account that can post there. For a custom flow, loop
   over the trigger's `attachments` array and post each item's `content` as the
   Adaptive Card. Do not post the complete envelope as text. Do not use the action
   that waits for a card response.
5. Prefer a standard channel in a support-only team to restrict access to request
   text and reporter email. Private/shared-channel compatibility varies by action
   and posting identity; verify it in your tenant before choosing those channels.
6. Save and enable the workflow. Assign a durable operational owner and co-owner(s)
   and maintain the Teams connection. Workflows belong to users and can become
   orphaned when an owner leaves. Configure failed-run monitoring/alerts, responder
   channel notifications, and suitable privacy/retention policies.
7. Put the entire generated webhook URL in `TEAMS_SUPPORT_WEBHOOK_URL`. Allow
   outbound HTTPS from the app server to the generated Microsoft endpoint. Use
   separate staging and production workflows/URLs, and rotate the URL if exposed.

If policy prohibits Anyone, this integration needs a separately designed Microsoft
Entra OAuth caller. Tenant-restricted triggers require appropriate access-token
claims and supported callers. Firebase tokens are not Entra tokens. Do not assume
a static token or arbitrary client-credentials grant will satisfy a user-restricted
trigger; no OAuth credential variables are used by this implementation.

## Payload Contract

The server constructs this envelope; the workflow must accept it. This example
omits contact details:

```json
{
  "type": "message",
  "attachments": [
    {
      "contentType": "application/vnd.microsoft.card.adaptive",
      "contentUrl": null,
      "content": {
        "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
        "type": "AdaptiveCard",
        "version": "1.2",
        "body": [
          {
            "type": "TextBlock",
            "text": "Example subject",
            "weight": "Bolder",
            "wrap": true
          },
          { "type": "TextBlock", "text": "Example message", "wrap": true },
          {
            "type": "FactSet",
            "facts": [
              {
                "title": "Time (UTC)",
                "value": "2026-10-04T00:00:00.000Z"
              }
            ]
          }
        ]
      }
    }
  ]
}
```

When `includeContactDetails` is true, the server appends Email (if available) and
Tenant to the facts. Email comes from the server-side user profile, falling back
to the authenticated session; missing email is omitted rather than replaced with
an ID or placeholder. Tenant and time are server-derived. Deactivated SQL profiles
are rejected whether or not contact details are included. User-controlled text is
escaped for card Markdown/HTML. The existing workflow and environment variables
do not need to change for this simplified card.

An opaque UUID remains only in sanitized server logs for internal correlation.
It is not returned in API responses or included in the Teams payload. Opting out
of contact details does not make the request anonymous to the application: tenant
and Firebase UID are still used internally for authorization and rate limiting.

## Authenticated API and Reliability

`POST /api/support-tickets` accepts only:

```json
{
  "subject": "Example subject",
  "description": "Example message",
  "includeContactDetails": true
}
```

- `description` is the request field mapped to the Teams message.
- `includeContactDetails` is an optional boolean. False or absent omits both
  Email and Tenant; other types are rejected.
- Both fields are trimmed; subject is 1-160 characters and description 1-3000
  characters. Request JSON is limited to 16 KB and serialized cards to 24 KB to
  leave headroom beneath Teams' approximately 28 KB message limit.
- Requires an authenticated current-tenant session with a Firebase UID and an
  admin/standard role. Cross-site browser Origins are rejected and JSON is
  required. Reverse proxies must preserve the external Host and correctly set
  forwarded protocol; the server already trusts one proxy hop. Check this in staging.
- One outbound attempt per user per 60 seconds, with concurrent attempts blocked.
  HTTP 429 includes `Retry-After`. The bounded cooldown is per process and resets
  on restart; it is not shared across app instances. Shared deployment rate
  limiting is required if stronger multi-instance controls are needed.
- Webhook requests carry JSON only, never browser cookies or Firebase tokens.
  Redirects are rejected. Requests are not automatically retried.
- Webhook 2xx yields HTTP 202 with `success: true` and
  `deliveryStatus: "accepted"`. This confirms workflow acceptance, not completion
  of the later Teams post action. Monitor workflow failures independently.
- Missing configuration returns 503; provider rejection/network errors return
  502; webhook timeout returns 504. Network/timeout errors report delivery as
  `unknown`: a post may already have been received and resubmission could duplicate
  it. API clients should not automatically retry uncertain outcomes; no reference
  is returned.
- There is no durable queue/outbox, persistent deduplication, or exactly-once
  delivery guarantee. Logs contain references and sanitized outcomes, not the
  webhook URL, complete request text, session dumps, or upstream response bodies.
- A Teams reply does not notify the submitter through the app. Support staff can
  follow up using the email shown on the card, when the user includes it.

## Anonymous External Website API

`POST /api/support-tickets/anonymous` accepts requests without a login, Firebase
token, or account lookup. The existing `POST /api/support-tickets` remains
authenticated. Anonymous requests are handled before session middleware and do
not use session cookies, even if a caller sends one. No public form is hosted by
this feature; your external website supplies its own form.

### Enablement

Set these variables on the API server, then restart/redeploy:

| Variable                    | Value                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| `SUPPORT_ANONYMOUS_ENABLED` | Exactly `true` to enable; defaults off. Disable and restart/redeploy to stop anonymous submissions. |

The endpoint accepts requests from any origin and requests without an Origin
header. It returns `Access-Control-Allow-Origin: *` when an Origin header is
present, and does not allow credentials. Missing tenant/webhook configuration
or a disabled feature fails closed with HTTP 503.

Reuse `TEAMS_SUPPORT_WEBHOOK_URL`, `TEAMS_SUPPORT_TIMEOUT_MS`, and the existing
application tenant configuration. The Teams workflow and card mapping do not
change. No API key, Teams URL, Firebase token or other secret belongs in the
external website's browser code. The generated webhook URL remains server-only.

### Request and Contact Details

```json
{
  "subject": "Website support request",
  "description": "Describe the issue here",
  "includeContactDetails": true,
  "email": "visitor@example.com"
}
```

- Subject and description retain the 160/3000-character limits. Only these fields,
  `includeContactDetails`, and `email` are accepted. Body/card limits remain
  16 KB/24 KB. Unknown fields, including client tenant, user ID, reference or
  webhook destination, are rejected.
- `includeContactDetails` must be a boolean when present. False or absent sends
  only subject, message and time to Teams, even when an email was supplied.
- Email is optional. A nonblank address must be a string, trimmed, at most 254
  characters, and pass a basic format check. Blank/absent email is allowed;
  invalid nonblank email is rejected even when contact details are disabled.
- With contact details enabled, provided email is included and the server's
  configured Tenant is appended. Missing email is omitted, not replaced with
  session email or an ID. Email is unverified user input; the Tenant identifies
  the receiving app instance, not verified tenant membership of the visitor.
- References, reporter names, Firebase UIDs and IP addresses are not included in
  the Teams card or API response. Sanitized server logs still use an internal UUID.

### Browser Integration

Call the full deployed API URL from the website using JSON and
`credentials: 'omit'`. The browser supplies Origin and performs an OPTIONS
preflight automatically. The endpoint allows POST/OPTIONS and Content-Type,
allows any Origin (with wildcard CORS), does not allow credentials, and exposes
Retry-After so your form can read cooldown responses.

```javascript
async function submitAnonymousSupport({
  subject,
  description,
  includeContactDetails = false,
  email = "",
}) {
  const body = { subject, description, includeContactDetails };
  if (includeContactDetails && email.trim()) body.email = email.trim();

  const response = await fetch(
    "https://your-api.example.com/api/support-tickets/anonymous",
    {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const payload = await response.json().catch(() => null);
  if (
    !response.ok ||
    !payload?.success ||
    payload.deliveryStatus !== "accepted"
  ) {
    const retryAfter = Number(response.headers.get("Retry-After")) || 0;
    const error = new Error(
      response.status === 429
        ? `Please wait ${retryAfter} seconds before submitting again.`
        : payload?.error ||
            "Submission could not be confirmed. Resubmitting could create a duplicate.",
    );
    error.retryAfter = retryAfter;
    error.deliveryStatus = payload?.deliveryStatus;
    throw error;
  }
  return payload;
}
```

Wire this helper to your form's submit handler, disable submission while pending,
and show errors using `textContent`. Clear the form only after HTTP 202 with
`deliveryStatus: 'accepted'`; preserve draft and contact choice on errors. This
confirms workflow acceptance, not the later Teams post. Honour Retry-After on
429; do not automatically retry uncertain network/502/504 outcomes. Check the
external website's Content Security Policy allows connections to the API host.

### Abuse Protection and Deployment Limits

- Rate limits only, as selected: 5 anonymous POST attempts per IP per 10-minute
  window and 20 anonymous POST attempts globally per 10-minute window. Validation
  errors and delivery failures consume quota; OPTIONS requests do not.
  HTTP 429 includes Retry-After. The global limiter runs first, so attempts blocked
  by the per-IP limiter still count against the global cap. Authenticated requests
  use their separate existing per-user cooldown.
- IPv6 addresses are grouped by the library's default subnet policy. Visitors
  behind a shared/NAT address can share the same quota. A malicious caller can
  exhaust the global quota and temporarily block legitimate anonymous requests.
- Wildcard CORS is not authentication or abuse protection: callers can submit
  directly without a browser, and distributed IPs can bypass per-IP quotas.
  If abuse occurs, disable the feature or separately add CAPTCHA and/or gateway
  protection.
- Counters use per-process memory, reset on restart, and are not shared across
  replicas/serverless instances. Before enabling on a multi-instance deployment,
  enforce aggregate quotas at a shared gateway/WAF or configure a shared limiter
  store. Shared infrastructure is not installed by this feature.
- The app currently trusts one proxy hop. Before enabling, verify actual ingress
  topology, proxy sanitization of forwarded headers, and that direct requests
  cannot forge trusted X-Forwarded-For. IP limits use Express `req.ip`; global
  proxy trust was not changed by this feature. Restrict ingress to the trusted
  proxy or explicitly correct deployment trust settings as appropriate.
- Anonymous means no account requirement, not network anonymity. Rate limiting
  processes IPs and hosting/proxy access logs may retain them; publish suitable
  privacy/retention information on the external website. No ticket database,
  account provisioning, attachment storage, automatic replies or durable queue
  is added.

## Verification

Run `node --test test/support-tickets.test.js test/my-account-support.test.js`,
then `npm test`. The focused tests mock the database and webhook, so they do not
send real channel messages or require Firebase credentials.

With a staging workflow configured, sign in as a standard user and submit two
clearly marked requests, one with contact details checked and one unchecked,
respecting the 60-second cooldown. Confirm one channel card per submission with
matching subject, message and time, plus successful workflow runs. Only the
checked submission should include Email and Tenant; neither card should include
reference, reporter name or Firebase UID.
Confirm the standalone and embedded My Account views no longer display support
logging, and that account navigation and embedded-frame sizing remain intact. Also
test a failed staging Teams action and verify operator failure alerts: trigger
acceptance is not delivery confirmation.

For anonymous rollout, enable a staging API with the external website's exact
origin and a staging webhook. Submit from a browser without credentials and verify
the preflight, readable response, one Teams card, and email included/omitted as
selected. Check blocked foreign Origins, 429 handling, disabled-feature behavior,
and continued authentication of My Account. Verify proxy/IP behavior and shared
rate-limit deployment gates before enabling production. Local automated tests
mock the webhook and do not send real Teams messages.

## References

- [Create an Incoming Webhook / Workflows](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook)
- [Teams webhook schema, authentication and limits](https://learn.microsoft.com/en-us/connectors/teams/)
- [Send messages in Teams using incoming webhooks](https://support.microsoft.com/en-us/office/create-incoming-webhooks-with-workflows-for-microsoft-teams-8ae491c7-0394-4861-ba59-055e33f75498)
