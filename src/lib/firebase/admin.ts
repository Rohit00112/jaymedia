import {
  RestAuth,
  RestFirestore,
  RestStorage,
  resolveFirebaseCredentials,
  type FirebaseServiceAccountCredentials,
  type RestAdminApp,
} from './rest-admin';

let adminApp: RestAdminApp | undefined;
let firestoreInstance: RestFirestore | undefined;
let authInstance: RestAuth | undefined;
let storageInstance: RestStorage | undefined;

function resolveAdminCredentials(): FirebaseServiceAccountCredentials | undefined {
  return resolveFirebaseCredentials({ allowPublicProjectIdFallback: false });
}

export function getAdminApp(): RestAdminApp | undefined {
  const credentials = resolveAdminCredentials();
  if (!credentials) {
    return undefined;
  }

  if (
    !adminApp ||
    adminApp.credentials.projectId !== credentials.projectId ||
    adminApp.credentials.clientEmail !== credentials.clientEmail
  ) {
    adminApp = { credentials };
    firestoreInstance = undefined;
    authInstance = undefined;
    storageInstance = undefined;
  }

  return adminApp;
}

export function isFirebaseAdminConfigured(): boolean {
  return Boolean(resolveAdminCredentials());
}

export function getAdminFirestore(): RestFirestore {
  const app = getAdminApp();
  if (!app) {
    throw new Error('Firebase Admin App not available');
  }
  if (!firestoreInstance) {
    firestoreInstance = new RestFirestore(app.credentials);
  }
  return firestoreInstance;
}

export function getAdminAuth(): RestAuth {
  const app = getAdminApp();
  if (!app) {
    throw new Error('Firebase Admin App not available');
  }
  if (!authInstance) {
    authInstance = new RestAuth(app.credentials.projectId);
  }
  return authInstance;
}

export function getAdminStorage(): RestStorage {
  const app = getAdminApp();
  if (!app) {
    throw new Error('Firebase Admin App not available');
  }
  if (!storageInstance) {
    storageInstance = new RestStorage(app.credentials);
  }
  return storageInstance;
}
