import { initializeApp, getApps, cert, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getStorage, type Storage } from 'firebase-admin/storage';

let resolvedAdminApp: App | undefined;

function normalizePrivateKey(raw?: string): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1);
  }
  return cleaned.replace(/\\n/g, '\n').replace(/\r/g, '').trim();
}

function resolveProjectId(): string | undefined {
  return (
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ||
    undefined
  );
}

export function getTicketingAdminApp(): App | undefined {
  if (resolvedAdminApp) {
    return resolvedAdminApp;
  }

  const existing = getApps();
  if (existing.length > 0) {
    resolvedAdminApp = existing[0];
    return resolvedAdminApp;
  }

  const projectId = resolveProjectId();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY);

  if (!projectId || !clientEmail || !privateKey) {
    return undefined;
  }

  try {
    resolvedAdminApp = initializeApp({
      credential: cert({
        projectId,
        clientEmail,
        privateKey,
      }),
      storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?.trim(),
    });
    return resolvedAdminApp;
  } catch (err) {
    console.error('[Ticketing Firebase Admin Init Error]:', err);
    return undefined;
  }
}

export function isTicketingAdminConfigured(): boolean {
  const projectId = resolveProjectId();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY);
  if (!projectId || !clientEmail || !privateKey) {
    return false;
  }
  return Boolean(getTicketingAdminApp());
}

export function getTicketingFirestore(): Firestore {
  const app = getTicketingAdminApp();
  if (!app) {
    throw new Error(
      'Firebase Admin SDK is not configured. Provide NEXT_PUBLIC_FIREBASE_PROJECT_ID (or FIREBASE_PROJECT_ID), FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.'
    );
  }
  return getFirestore(app);
}

export function getTicketingAuth(): Auth {
  const app = getTicketingAdminApp();
  if (!app) {
    throw new Error('Firebase Admin SDK is not configured.');
  }
  return getAuth(app);
}

export function getTicketingStorage(): Storage {
  const app = getTicketingAdminApp();
  if (!app) {
    throw new Error('Firebase Admin SDK is not configured.');
  }
  return getStorage(app);
}
