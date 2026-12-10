# Firebase Tenant Access

Collection Paradise uses Firebase Authentication to establish identity and Firestore to decide whether that identity can access a deployed tenant.

## Tenant configuration

Set `TENANT_ID` in the environment for every deployed instance:

```env
# Hume deployment
TENANT_ID=Hume

# Yarra deployment
TENANT_ID=Yarra

# Demo deployment
TENANT_ID=Demo
```

When `TENANT_ID` is not set, the server uses `Demo`. This fallback is intended for local testing. Production deployments should always set `TENANT_ID` explicitly.

The existing `FIREBASE_SERVICE_ACCOUNT_JSON` environment variable must identify a service account that can read the Firestore `users` collection.

## Firestore user document

The Firestore document path must use the Firebase Authentication UID as its document ID:

```text
users/{firebaseUid}
```

For example, a user whose Firebase UID is `1LNtEW8zrwM532cuh2bArfl8qML2` must be stored at:

```text
users/1LNtEW8zrwM532cuh2bArfl8qML2
```

Keep the existing profile fields. Tenant memberships are stored in a `tenants` subcollection below the user document. A membership is standard by default; set `admin` to the boolean value `true` to grant administrator access.

```js
// users/1LNtEW8zrwM532cuh2bArfl8qML2
{
  userId: '1LNtEW8zrwM532cuh2bArfl8qML2',
  displayName: 'Vania',
  email: 'vaniao@hume.vic.gov.au',
  createdAt: <Firestore timestamp>,
  updatedAt: <Firestore timestamp>
}

// users/1LNtEW8zrwM532cuh2bArfl8qML2/tenants/{membershipDocumentId}
{
  tenantId: 'Demo',
  admin: true
}
```

The matching `tenantId` grants tenancy access. The server derives the session role as follows:

- `admin: true` becomes `admin`.
- `admin: false`, a missing `admin` field, or a non-boolean value becomes `standard`.

A tenant membership is denied only when no document in `users/{firebaseUid}/tenants` has `tenantId` equal to the configured tenant or when the matching membership has `active: false`.

## Login outcomes

1. Firebase verifies the submitted ID token.
2. The server reads `users/{firebaseUid}` from Firestore.
3. The server searches `users/{firebaseUid}/tenants` for `tenantId == TENANT_ID`.
4. An approved role is saved in the Express session as `session.tenancy`.

The login endpoint returns:

| Condition                                            | Status | Message                           |
| ---------------------------------------------------- | ------ | --------------------------------- |
| Firebase token invalid or expired                    | 401    | Firebase login failed             |
| Firestore user document missing or mismatched        | 403    | User does not exist               |
| User has no active membership for the current tenant | 403    | User does not have tenancy access |
| Valid tenant membership                              | 200    | Login successful                  |

The session and `/api/auth-status` return the approved tenant ID and role. The browser uses that role to hide admin-only controls, while the server independently rejects protected mutations from standard users with `403 Administrator access required`.

## Managing access

To grant access, add a document in `users/{firebaseUid}/tenants` with `tenantId` equal to the tenant document ID used by the deployment. The membership document ID itself is not used by the login check. Add `admin: true` only for administrators; leave it absent or set it to `false` for standard users. To revoke access, delete that membership document or set `active: false`.

The `tenants/{tenantId}` collection continues to describe tenancy metadata such as `name`, `apiUrl`, and `endpointUrl`; it is not used as the membership source in this implementation.
