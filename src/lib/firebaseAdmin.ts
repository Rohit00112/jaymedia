import {
  RestAuth,
  RestFirestore,
  RestStorage,
  resolveFirebaseCredentials,
  type FirebaseServiceAccountCredentials,
  type RestAdminApp,
} from './firebase/rest-admin';

let resolvedAdminApp: RestAdminApp | undefined;
let firestoreInstance: RestFirestore | undefined;
let authInstance: RestAuth | undefined;
let storageInstance: RestStorage | undefined;

function resolveTicketingCredentials():
  | FirebaseServiceAccountCredentials
  | undefined {
  return resolveFirebaseCredentials({ allowPublicProjectIdFallback: true });
}

export function getTicketingAdminApp(): RestAdminApp | undefined {
  const credentials = resolveTicketingCredentials();
  if (!credentials) {
    return undefined;
  }

  if (
    !resolvedAdminApp ||
    resolvedAdminApp.credentials.projectId !== credentials.projectId ||
    resolvedAdminApp.credentials.clientEmail !== credentials.clientEmail
  ) {
    resolvedAdminApp = { credentials };
    firestoreInstance = undefined;
    authInstance = undefined;
    storageInstance = undefined;
  }

  return resolvedAdminApp;
}

export function isTicketingAdminConfigured(): boolean {
  return Boolean(resolveTicketingCredentials());
}

export function getTicketingFirestore(): RestFirestore {
  const app = getTicketingAdminApp();
  if (!app) {
    throw new Error(
      'Firebase Admin SDK is not configured. Provide NEXT_PUBLIC_FIREBASE_PROJECT_ID (or FIREBASE_PROJECT_ID), FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.'
    );
  }
  if (!firestoreInstance) {
    firestoreInstance = new RestFirestore(app.credentials);
  }
  return firestoreInstance;
}

export function getTicketingAuth(): RestAuth {
  const app = getTicketingAdminApp();
  if (!app) {
    throw new Error('Firebase Admin SDK is not configured.');
  }
  if (!authInstance) {
    authInstance = new RestAuth(app.credentials.projectId);
  }
  return authInstance;
}

export function getTicketingStorage(): RestStorage {
  const app = getTicketingAdminApp();
  if (!app) {
    throw new Error('Firebase Admin SDK is not configured.');
  }
  if (!storageInstance) {
    storageInstance = new RestStorage(app.credentials);
  }
  return storageInstance;
}
