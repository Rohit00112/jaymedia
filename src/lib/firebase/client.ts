import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import type { FirebaseStorage } from 'firebase/storage';
import { firebaseConfig, isFirebaseClientConfigured } from './config';

let app: FirebaseApp | undefined;
let auth: Auth | undefined;
let db: Firestore | undefined;
let storage: FirebaseStorage | undefined;

export function getFirebaseApp(): FirebaseApp {
  if (!app) {
    if (!isFirebaseClientConfigured) {
      throw new Error(
        'Firebase Client SDK is not configured. Please add the NEXT_PUBLIC_FIREBASE_* environment variables in your deployment dashboard or .env.local.'
      );
    }
    app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  }
  return app;
}

export function getFirebaseAuth(): Auth {
  if (!auth) {
    auth = getAuth(getFirebaseApp());
  }
  return auth;
}

export function getFirebaseDb(): Firestore {
  if (typeof window === 'undefined') {
    throw new Error('Firebase Firestore client cannot be initialized during SSR.');
  }
  if (!db) {
    // Dynamic require so protobufjs/grpc is never loaded on server or Workers runtimes
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getFirestore } = require('firebase/firestore');
    db = getFirestore(getFirebaseApp());
  }
  return db!;
}

export function getFirebaseStorage(): FirebaseStorage {
  if (typeof window === 'undefined') {
    throw new Error('Firebase Storage client cannot be initialized during SSR.');
  }
  if (!storage) {
    // Dynamic require so heavy storage SDK is never loaded on server or Workers runtimes
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getStorage } = require('firebase/storage');
    storage = getStorage(getFirebaseApp());
  }
  return storage!;
}
