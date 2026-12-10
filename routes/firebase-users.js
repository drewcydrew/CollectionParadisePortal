const express = require('express');
const { FieldPath } = require('firebase-admin/firestore');

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MEMBERSHIP_SCAN_BATCH_SIZE = 100;

function parsePageSize(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.min(parsed, MAX_PAGE_SIZE);
}

function decodeMembershipPageToken(value) {
  if (!value) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    if (!decoded || typeof decoded.path !== 'string' || !/^users\/[^/]+\/tenants\/[^/]+$/.test(decoded.path)) {
      return null;
    }
    return decoded.path;
  } catch (_error) {
    return null;
  }
}

function encodeMembershipPageToken(documentPath) {
  return Buffer.from(JSON.stringify({ path: documentPath }), 'utf8').toString('base64url');
}

function formatTimestamp(value) {
  if (!value || typeof value.toDate !== 'function') {
    return null;
  }

  const date = value.toDate();
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function normalizeOptionalText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function resolveMembershipRole(membership) {
  if (!membership || membership.active === false) {
    return null;
  }
  return membership.admin === true ? 'admin' : 'standard';
}

// Listing is always scoped to one tenant, so the membership doc is known up front.
function createUserProjection(userDocument, membership) {
  const user = userDocument.data() || {};

  return {
    id: userDocument.id,
    displayName: normalizeOptionalText(user.displayName),
    email: normalizeOptionalText(user.email),
    createdAt: formatTimestamp(user.createdAt),
    updatedAt: formatTimestamp(user.updatedAt),
    role: resolveMembershipRole(membership)
  };
}

module.exports = function(firebaseFirestore) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const pageSize = parsePageSize(req.query.pageSize);
    const requesterFirebaseId = req.session?.firebase?.uid || null;

    try {
      const membershipTokenPath = decodeMembershipPageToken(req.query.nextPageToken);
      let scanAfterDocument = null;

      if (membershipTokenPath) {
        const membershipTokenDocument = await firebaseFirestore.doc(membershipTokenPath).get();
        if (!membershipTokenDocument.exists) {
          return res.status(400).json({ error: 'Invalid users page token.' });
        }
        scanAfterDocument = membershipTokenDocument;
      }

      const activeMemberships = [];
      let reachedEnd = false;
      while (activeMemberships.length <= pageSize && !reachedEnd) {
        let membershipQuery = firebaseFirestore
          .collectionGroup('tenants')
          .where('tenantId', '==', req.session.tenancy.id)
          .orderBy(FieldPath.documentId())
          .limit(MEMBERSHIP_SCAN_BATCH_SIZE);

        if (scanAfterDocument) {
          membershipQuery = membershipQuery.startAfter(scanAfterDocument);
        }

        const membershipSnapshot = await membershipQuery.get();
        if (membershipSnapshot.empty) {
          reachedEnd = true;
          break;
        }

        membershipSnapshot.docs.forEach((membershipDocument) => {
          const membership = membershipDocument.data() || {};
          if (membership.active !== false) {
            activeMemberships.push(membershipDocument);
          }
        });
        scanAfterDocument = membershipSnapshot.docs[membershipSnapshot.docs.length - 1];
        reachedEnd = membershipSnapshot.docs.length < MEMBERSHIP_SCAN_BATCH_SIZE;
      }

      const pageMemberships = activeMemberships.slice(0, pageSize);
      const users = await Promise.all(pageMemberships.map(async (membershipDocument) => {
        const userDocument = membershipDocument.ref.parent.parent;
        return createUserProjection(await userDocument.get(), membershipDocument.data() || {});
      }));
      const hasNextPage = activeMemberships.length > pageSize;
      const nextPageToken = hasNextPage && pageMemberships.length > 0
        ? encodeMembershipPageToken(pageMemberships[pageMemberships.length - 1].ref.path)
        : null;

      console.log('[firebase-users] Listed tenant users', {
        tenantId: req.session.tenancy.id,
        requesterFirebaseId,
        pageSize,
        returned: users.length,
        hasNextPage
      });

      return res.json({ users, nextPageToken });
    } catch (error) {
      console.error('[firebase-users] Failed to list users', {
        tenantId: req.session?.tenancy?.id || null,
        requesterFirebaseId,
        pageSize,
        error: error.message
      });
      return res.status(500).json({ error: 'Failed to load Firebase users.' });
    }
  });

  return router;
};
