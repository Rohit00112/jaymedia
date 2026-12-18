import {
  SignJWT,
  createRemoteJWKSet,
  importPKCS8,
  jwtVerify,
  type KeyLike,
} from 'jose';

export interface FirebaseServiceAccountCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  storageBucket?: string;
}

export interface DecodedFirebaseIdToken {
  uid: string;
  email?: string;
  [key: string]: unknown;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FirestoreDocumentData = { [field: string]: any };

export interface RestDocumentSnapshot<T = FirestoreDocumentData> {
  readonly exists: boolean;
  readonly id: string;
  readonly ref: RestDocumentReference;
  data(): T | undefined;
}

export interface RestQueryDocumentSnapshot<T = FirestoreDocumentData>
  extends RestDocumentSnapshot<T> {
  readonly exists: true;
  data(): T;
}

export interface RestQuerySnapshot<T = FirestoreDocumentData> {
  readonly empty: boolean;
  readonly size: number;
  readonly docs: Array<RestQueryDocumentSnapshot<T>>;
}

export type WhereFilterOp =
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'in'
  | 'array-contains';

export interface RestSetOptions {
  merge?: boolean;
}

type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { bytesValue: string }
  | { referenceValue: string }
  | { geoPointValue: { latitude: number; longitude: number } }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreRestDocument {
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

interface FirestoreFieldTransform {
  fieldPath: string;
  increment?: FirestoreValue;
}

interface FirestoreRestWrite {
  update?: {
    name: string;
    fields: Record<string, FirestoreValue>;
  };
  updateMask?: {
    fieldPaths: string[];
  };
  updateTransforms?: FirestoreFieldTransform[];
  transform?: {
    document: string;
    fieldTransforms: FirestoreFieldTransform[];
  };
  currentDocument?: {
    exists?: boolean;
  };
  delete?: string;
}

export interface AtomicFieldAssignment {
  path: string[];
  value: unknown;
}

export interface AtomicFieldIncrement {
  path: string[];
  delta: number;
}

interface CachedToken {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
}

interface CachedPrivateKey {
  rawKey: string;
  key: KeyLike;
}

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
  )
);

const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/datastore',
  'https://www.googleapis.com/auth/devstorage.full_control',
  'https://www.googleapis.com/auth/identitytoolkit',
].join(' ');

const MAX_SAFE_FIRESTORE_INT = 9007199254740991;
const MIN_SAFE_FIRESTORE_INT = -9007199254740991;

interface CachedAuthRevocation {
  disabled: boolean;
  validSince: number;
  checkedAtMs: number;
}

const globalRest = globalThis as typeof globalThis & {
  __jmmGoogleAccessToken?: CachedToken;
  __jmmGoogleAccessTokenPromise?: Promise<string>;
  __jmmGooglePrivateKey?: CachedPrivateKey;
  __jmmAuthRevocationCache?: Map<string, CachedAuthRevocation>;
};

function getAuthRevocationCache(): Map<string, CachedAuthRevocation> {
  if (!globalRest.__jmmAuthRevocationCache) {
    globalRest.__jmmAuthRevocationCache = new Map();
  }
  return globalRest.__jmmAuthRevocationCache;
}

/**
 * Normalizes a PEM private key from environment variables (handles escaped newlines and surrounding quotes).
 */
export function normalizeFirebasePrivateKey(raw?: string): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1);
  }
  const normalized = cleaned.replace(/\\n/g, '\n').replace(/\r/g, '').trim();
  return normalized || undefined;
}

/**
 * Resolves Firebase service account credentials from environment variables.
 */
export function resolveFirebaseCredentials(options?: {
  allowPublicProjectIdFallback?: boolean;
}): FirebaseServiceAccountCredentials | undefined {
  const projectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    (options?.allowPublicProjectIdFallback
      ? process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim()
      : undefined);
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = normalizeFirebasePrivateKey(
    process.env.FIREBASE_PRIVATE_KEY
  );

  if (!projectId || !clientEmail || !privateKey) {
    return undefined;
  }

  return {
    projectId,
    clientEmail,
    privateKey,
    storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?.trim(),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function toFirestoreValue(value: unknown): FirestoreValue {
  if (value === null) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (
      Number.isInteger(value) &&
      value >= MIN_SAFE_FIRESTORE_INT &&
      value <= MAX_SAFE_FIRESTORE_INT
    ) {
      return { integerValue: String(value) };
    }
    return { doubleValue: Number.isFinite(value) ? value : 0 };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (value instanceof Uint8Array) {
    return { bytesValue: bytesToBase64(value) };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value
          .filter((item) => item !== undefined)
          .map((item) => toFirestoreValue(item)),
      },
    };
  }
  if (isPlainObject(value)) {
    return {
      mapValue: {
        fields: toFirestoreFields(value),
      },
    };
  }
  return { stringValue: String(value) };
}

function toFirestoreFields(
  obj: Record<string, unknown>
): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val === undefined) continue;
    fields[key] = toFirestoreValue(val);
  }
  return fields;
}

function fromFirestoreValue(value: FirestoreValue): unknown {
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('stringValue' in value) return value.stringValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('bytesValue' in value) return value.bytesValue;
  if ('referenceValue' in value) return value.referenceValue;
  if ('geoPointValue' in value) return value.geoPointValue;
  if ('arrayValue' in value) {
    return (value.arrayValue?.values ?? []).map((item) =>
      fromFirestoreValue(item)
    );
  }
  if ('mapValue' in value) {
    return fromFirestoreFields(value.mapValue?.fields ?? {});
  }
  return undefined;
}

function fromFirestoreFields(
  fields: Record<string, FirestoreValue>
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(fields)) {
    result[key] = fromFirestoreValue(val);
  }
  return result;
}

function escapeFieldPathSegment(segment: string): string {
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(segment)) {
    return segment;
  }
  const escaped = segment.replace(/\\/g, '\\\\').replace(/`/g, '\\`');
  return `\`${escaped}\``;
}

function expandUpdateData(data: Record<string, unknown>): {
  nested: Record<string, unknown>;
  fieldPaths: string[];
} {
  const nested: Record<string, unknown> = {};
  const fieldPaths: string[] = [];

  for (const [rawKey, value] of Object.entries(data)) {
    if (value === undefined) continue;
    const segments = rawKey.includes('.') ? rawKey.split('.') : [rawKey];
    fieldPaths.push(segments.map(escapeFieldPathSegment).join('.'));

    let cursor: Record<string, unknown> = nested;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i];
      if (!isPlainObject(cursor[seg])) {
        cursor[seg] = {};
      }
      cursor = cursor[seg] as Record<string, unknown>;
    }
    cursor[segments[segments.length - 1]] = value;
  }

  return { nested, fieldPaths };
}

async function getCryptoPrivateKey(privateKeyPem: string): Promise<KeyLike> {
  if (
    globalRest.__jmmGooglePrivateKey &&
    globalRest.__jmmGooglePrivateKey.rawKey === privateKeyPem
  ) {
    return globalRest.__jmmGooglePrivateKey.key;
  }
  const key = await importPKCS8(privateKeyPem, 'RS256');
  globalRest.__jmmGooglePrivateKey = { rawKey: privateKeyPem, key };
  return key;
}

async function getGoogleAccessToken(
  creds: FirebaseServiceAccountCredentials
): Promise<string> {
  const cacheKey = `${creds.projectId}:${creds.clientEmail}`;
  const nowMs = Date.now();
  const cached = globalRest.__jmmGoogleAccessToken;
  if (
    cached &&
    cached.cacheKey === cacheKey &&
    cached.expiresAtMs - 60_000 > nowMs
  ) {
    return cached.accessToken;
  }

  if (globalRest.__jmmGoogleAccessTokenPromise) {
    return globalRest.__jmmGoogleAccessTokenPromise;
  }

  const tokenPromise = (async () => {
    const key = await getCryptoPrivateKey(creds.privateKey);
    const nowSec = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: OAUTH_SCOPES })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(creds.clientEmail)
      .setSubject(creds.clientEmail)
      .setAudience('https://oauth2.googleapis.com/token')
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 3600)
      .sign(key);

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        `Google OAuth token exchange failed (${res.status}): ${text}`
      );
    }

    const json = (await res.json()) as {
      access_token: string;
      expires_in?: number;
    };
    const expiresInSec = Number(json.expires_in) || 3600;
    globalRest.__jmmGoogleAccessToken = {
      cacheKey,
      accessToken: json.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    };
    return json.access_token;
  })().finally(() => {
    globalRest.__jmmGoogleAccessTokenPromise = undefined;
  });

  globalRest.__jmmGoogleAccessTokenPromise = tokenPromise;
  return tokenPromise;
}

export class RestApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'RestApiError';
    this.status = status;
  }
}

async function googleFetch(
  creds: FirebaseServiceAccountCredentials,
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const token = await getGoogleAccessToken(creds);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(url, { ...init, headers });
}

function encodeDocumentPath(docPath: string): string {
  return docPath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildWriteForSet(
  docName: string,
  data: object,
  options?: RestSetOptions
): FirestoreRestWrite {
  const record = data as Record<string, unknown>;
  if (options?.merge) {
    const fieldPaths = Object.entries(record)
      .filter(([, val]) => val !== undefined)
      .map(([key]) => escapeFieldPathSegment(key));
    return {
      update: {
        name: docName,
        fields: toFirestoreFields(record),
      },
      updateMask: {
        fieldPaths,
      },
    };
  }
  return {
    update: {
      name: docName,
      fields: toFirestoreFields(record),
    },
  };
}

function buildWriteForUpdate(
  docName: string,
  data: object
): FirestoreRestWrite {
  const { nested, fieldPaths } = expandUpdateData(
    data as Record<string, unknown>
  );
  return {
    update: {
      name: docName,
      fields: toFirestoreFields(nested),
    },
    updateMask: {
      fieldPaths,
    },
    currentDocument: {
      exists: true,
    },
  };
}

/**
 * Builds a lock-free Firestore REST v1 Write combining exact-path field assignments
 * and server-side atomic `increment` transforms (safe for keys containing spaces, slashes, or dots).
 */
export function buildAtomicUpdateWrite(
  docName: string,
  options: {
    set?: AtomicFieldAssignment[];
    increments?: AtomicFieldIncrement[];
    requireExists?: boolean;
  }
): FirestoreRestWrite | null {
  const nested: Record<string, unknown> = {};
  const fieldPaths: string[] = [];

  for (const item of options.set ?? []) {
    if (item.value === undefined || item.path.length === 0) continue;
    fieldPaths.push(item.path.map(escapeFieldPathSegment).join('.'));
    let cursor: Record<string, unknown> = nested;
    for (let i = 0; i < item.path.length - 1; i += 1) {
      const seg = item.path[i];
      if (!isPlainObject(cursor[seg])) {
        cursor[seg] = {};
      }
      cursor = cursor[seg] as Record<string, unknown>;
    }
    cursor[item.path[item.path.length - 1]] = item.value;
  }

  const fieldTransforms: FirestoreFieldTransform[] = [];
  for (const inc of options.increments ?? []) {
    if (inc.path.length === 0 || !Number.isFinite(inc.delta) || inc.delta === 0) {
      continue;
    }
    fieldTransforms.push({
      fieldPath: inc.path.map(escapeFieldPathSegment).join('.'),
      increment: toFirestoreValue(inc.delta),
    });
  }

  if (fieldPaths.length === 0 && fieldTransforms.length === 0) {
    return null;
  }

  const precondition =
    options.requireExists === false ? undefined : { exists: true };

  if (fieldPaths.length > 0) {
    return {
      update: {
        name: docName,
        fields: toFirestoreFields(nested),
      },
      updateMask: {
        fieldPaths,
      },
      ...(fieldTransforms.length > 0
        ? { updateTransforms: fieldTransforms }
        : {}),
      ...(precondition ? { currentDocument: precondition } : {}),
    };
  }

  return {
    transform: {
      document: docName,
      fieldTransforms,
    },
    ...(precondition ? { currentDocument: precondition } : {}),
  };
}

function mapWhereOp(op: WhereFilterOp): string {
  switch (op) {
    case '==':
      return 'EQUAL';
    case '!=':
      return 'NOT_EQUAL';
    case '<':
      return 'LESS_THAN';
    case '<=':
      return 'LESS_THAN_OR_EQUAL';
    case '>':
      return 'GREATER_THAN';
    case '>=':
      return 'GREATER_THAN_OR_EQUAL';
    case 'in':
      return 'IN';
    case 'array-contains':
      return 'ARRAY_CONTAINS';
  }
}

/**
 * Lightweight Firestore REST v1 DocumentReference compatible with Firebase Admin SDK calls.
 */
export class RestDocumentReference {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  private readonly db: RestFirestore;

  constructor(db: RestFirestore, path: string) {
    this.db = db;
    this.path = path.replace(/^\/+|\/+$/g, '');
    const parts = this.path.split('/');
    this.id = parts[parts.length - 1] || '';
    this.name = `${this.db.documentsName}/${this.path}`;
  }

  /** Reads the document once from Firestore REST API. */
  async get(): Promise<RestDocumentSnapshot> {
    return this.db.getDocument(this);
  }

  /** Creates, overwrites, or merges fields into the document. */
  async set(data: object, options?: RestSetOptions): Promise<void> {
    return this.db.setDocument(this, data, options);
  }

  /** Updates specified fields on an existing document. */
  async update(data: object): Promise<void> {
    return this.db.updateDocument(this, data);
  }

  /** Applies lock-free atomic field assignments and server-side numeric increments. */
  async atomicUpdate(options: {
    set?: AtomicFieldAssignment[];
    increments?: AtomicFieldIncrement[];
    requireExists?: boolean;
  }): Promise<void> {
    return this.db.atomicUpdateDocument(this, options);
  }

  /** Deletes the document if it exists. */
  async delete(): Promise<void> {
    return this.db.deleteDocument(this);
  }
}

interface QueryFilter {
  field: string;
  op: WhereFilterOp;
  value: unknown;
}

interface QueryOrder {
  field: string;
  direction: 'asc' | 'desc';
}

/**
 * Lightweight Firestore REST v1 Query supporting `.where()`, `.orderBy()`, `.limit()`, and `.get()`.
 */
export class RestQuery {
  protected readonly db: RestFirestore;
  protected readonly collectionId: string;
  protected readonly filters: QueryFilter[];
  protected readonly orders: QueryOrder[];
  protected readonly maxResults?: number;

  constructor(
    db: RestFirestore,
    collectionId: string,
    filters: QueryFilter[] = [],
    maxResults?: number,
    orders: QueryOrder[] = []
  ) {
    this.db = db;
    this.collectionId = collectionId;
    this.filters = filters;
    this.maxResults = maxResults;
    this.orders = orders;
  }

  /** Returns a new Query filtered by the specified field condition. */
  where(field: string, op: WhereFilterOp, value: unknown): RestQuery {
    return new RestQuery(
      this.db,
      this.collectionId,
      [...this.filters, { field, op, value }],
      this.maxResults,
      this.orders
    );
  }

  /** Returns a new Query ordered by the specified field and direction. */
  orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): RestQuery {
    return new RestQuery(
      this.db,
      this.collectionId,
      this.filters,
      this.maxResults,
      [...this.orders, { field, direction }]
    );
  }

  /** Returns a new Query capped at `n` documents. */
  limit(n: number): RestQuery {
    return new RestQuery(
      this.db,
      this.collectionId,
      this.filters,
      n,
      this.orders
    );
  }

  /** Executes the structured query against Firestore REST `:runQuery`. */
  async get(): Promise<RestQuerySnapshot> {
    return this.db.runQuery(
      this.collectionId,
      this.filters,
      this.maxResults,
      this.orders
    );
  }
}

/**
 * Lightweight Firestore REST v1 CollectionReference.
 */
export class RestCollectionReference extends RestQuery {
  constructor(db: RestFirestore, collectionId: string) {
    super(db, collectionId);
  }

  /** Returns a DocumentReference for the given document ID. */
  doc(id: string): RestDocumentReference {
    return new RestDocumentReference(this.db, `${this.collectionId}/${id}`);
  }
}

/**
 * Batched write builder backed by Firestore REST `:commit`.
 */
export class RestWriteBatch {
  private readonly db: RestFirestore;
  private readonly writes: FirestoreRestWrite[] = [];

  constructor(db: RestFirestore) {
    this.db = db;
  }

  set(
    ref: RestDocumentReference,
    data: object,
    options?: RestSetOptions
  ): this {
    this.writes.push(buildWriteForSet(ref.name, data, options));
    return this;
  }

  update(ref: RestDocumentReference, data: object): this {
    this.writes.push(buildWriteForUpdate(ref.name, data));
    return this;
  }

  delete(ref: RestDocumentReference): this {
    this.writes.push({ delete: ref.name });
    return this;
  }

  async commit(): Promise<void> {
    await this.db.commitWrites(this.writes);
  }
}

/**
 * Interactive read-write Firestore REST transaction compatible with `db.runTransaction`.
 */
export class RestTransaction {
  private readonly db: RestFirestore;
  private readonly transactionToken: string;
  readonly writes: FirestoreRestWrite[] = [];

  constructor(db: RestFirestore, transactionToken: string) {
    this.db = db;
    this.transactionToken = transactionToken;
  }

  /** Reads a document inside the active Firestore transaction. */
  async get(ref: RestDocumentReference): Promise<RestDocumentSnapshot> {
    return this.db.getDocument(ref, this.transactionToken);
  }

  /** Queues a document set/merge inside the transaction. */
  set(
    ref: RestDocumentReference,
    data: object,
    options?: RestSetOptions
  ): this {
    this.writes.push(buildWriteForSet(ref.name, data, options));
    return this;
  }

  /** Queues a document update inside the transaction. */
  update(ref: RestDocumentReference, data: object): this {
    this.writes.push(buildWriteForUpdate(ref.name, data));
    return this;
  }

  /** Queues a document delete inside the transaction. */
  delete(ref: RestDocumentReference): this {
    this.writes.push({ delete: ref.name });
    return this;
  }
}

/**
 * Web-standard Firestore client using the Firestore REST API v1 (compatible with Cloudflare Workers).
 */
export class RestFirestore {
  readonly creds: FirebaseServiceAccountCredentials;
  readonly documentsName: string;
  readonly documentsBaseUrl: string;

  constructor(creds: FirebaseServiceAccountCredentials) {
    this.creds = creds;
    this.documentsName = `projects/${creds.projectId}/databases/(default)/documents`;
    this.documentsBaseUrl = `https://firestore.googleapis.com/v1/${this.documentsName}`;
  }

  /** Returns a CollectionReference for the top-level collection name. */
  collection(name: string): RestCollectionReference {
    return new RestCollectionReference(this, name);
  }

  /** Creates a new WriteBatch. */
  batch(): RestWriteBatch {
    return new RestWriteBatch(this);
  }

  async getDocument(
    ref: RestDocumentReference,
    transactionToken?: string
  ): Promise<RestDocumentSnapshot> {
    const base = `${this.documentsBaseUrl}/${encodeDocumentPath(ref.path)}`;
    const url = transactionToken
      ? `${base}?transaction=${encodeURIComponent(transactionToken)}`
      : base;

    const res = await googleFetch(this.creds, url, { method: 'GET' });
    if (res.status === 404) {
      return {
        exists: false,
        id: ref.id,
        ref,
        data: () => undefined,
      };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new RestApiError(
        `Firestore GET ${ref.path} failed (${res.status}): ${text}`,
        res.status
      );
    }

    const doc = (await res.json()) as FirestoreRestDocument;
    const decoded = fromFirestoreFields(doc.fields ?? {});
    return {
      exists: true,
      id: ref.id,
      ref,
      data: () => decoded,
    };
  }

  async setDocument(
    ref: RestDocumentReference,
    data: object,
    options?: RestSetOptions
  ): Promise<void> {
    const write = buildWriteForSet(ref.name, data, options);
    if (options?.merge && write.updateMask && write.updateMask.fieldPaths.length === 0) {
      await this.commitWrites([write]);
      return;
    }

    const params = new URLSearchParams();
    if (write.updateMask) {
      for (const fp of write.updateMask.fieldPaths) {
        params.append('updateMask.fieldPaths', fp);
      }
    }
    const qs = params.toString();
    const url = `${this.documentsBaseUrl}/${encodeDocumentPath(ref.path)}${qs ? `?${qs}` : ''}`;

    const res = await googleFetch(this.creds, url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: write.update?.fields ?? {} }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new RestApiError(
        `Firestore SET ${ref.path} failed (${res.status}): ${text}`,
        res.status
      );
    }
  }

  async updateDocument(ref: RestDocumentReference, data: object): Promise<void> {
    const write = buildWriteForUpdate(ref.name, data);
    const params = new URLSearchParams();
    params.set('currentDocument.exists', 'true');
    for (const fp of write.updateMask?.fieldPaths ?? []) {
      params.append('updateMask.fieldPaths', fp);
    }
    const url = `${this.documentsBaseUrl}/${encodeDocumentPath(ref.path)}?${params.toString()}`;

    const res = await googleFetch(this.creds, url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: write.update?.fields ?? {} }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new RestApiError(
        `Firestore UPDATE ${ref.path} failed (${res.status}): ${text}`,
        res.status
      );
    }
  }

  async deleteDocument(ref: RestDocumentReference): Promise<void> {
    const url = `${this.documentsBaseUrl}/${encodeDocumentPath(ref.path)}`;
    const res = await googleFetch(this.creds, url, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) {
      const text = await res.text().catch(() => '');
      throw new RestApiError(
        `Firestore DELETE ${ref.path} failed (${res.status}): ${text}`,
        res.status
      );
    }
  }

  async runQuery(
    collectionId: string,
    filters: QueryFilter[],
    limit?: number,
    orders: QueryOrder[] = []
  ): Promise<RestQuerySnapshot> {
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId }],
    };

    if (filters.length === 1) {
      const f = filters[0];
      structuredQuery.where = {
        fieldFilter: {
          field: { fieldPath: f.field },
          op: mapWhereOp(f.op),
          value: toFirestoreValue(f.value),
        },
      };
    } else if (filters.length > 1) {
      structuredQuery.where = {
        compositeFilter: {
          op: 'AND',
          filters: filters.map((f) => ({
            fieldFilter: {
              field: { fieldPath: f.field },
              op: mapWhereOp(f.op),
              value: toFirestoreValue(f.value),
            },
          })),
        },
      };
    }

    if (orders.length > 0) {
      structuredQuery.orderBy = orders.map((o) => ({
        field: { fieldPath: o.field },
        direction: o.direction === 'desc' ? 'DESCENDING' : 'ASCENDING',
      }));
    }

    if (typeof limit === 'number' && limit > 0) {
      structuredQuery.limit = limit;
    }

    const res = await googleFetch(
      this.creds,
      `${this.documentsBaseUrl}:runQuery`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ structuredQuery }),
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new RestApiError(
        `Firestore runQuery ${collectionId} failed (${res.status}): ${text}`,
        res.status
      );
    }

    const rows = (await res.json()) as Array<{
      document?: FirestoreRestDocument;
    }>;

    const docs: Array<RestQueryDocumentSnapshot> = [];
    for (const row of rows) {
      if (!row.document) continue;
      const docName = row.document.name;
      const id = docName.split('/').pop() || '';
      const ref = new RestDocumentReference(this, `${collectionId}/${id}`);
      const decoded = fromFirestoreFields(row.document.fields ?? {});
      docs.push({
        exists: true,
        id,
        ref,
        data: () => decoded,
      });
    }

    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
    };
  }

  async atomicUpdateDocument(
    ref: RestDocumentReference,
    options: {
      set?: AtomicFieldAssignment[];
      increments?: AtomicFieldIncrement[];
      requireExists?: boolean;
    }
  ): Promise<void> {
    const write = buildAtomicUpdateWrite(ref.name, options);
    if (!write) return;
    await this.commitWrites([write]);
  }

  async commitWrites(
    writes: FirestoreRestWrite[],
    transactionToken?: string
  ): Promise<void> {
    if (writes.length === 0) return;

    if (transactionToken) {
      const res = await googleFetch(
        this.creds,
        `${this.documentsBaseUrl}:commit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transaction: transactionToken, writes }),
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new RestApiError(
          `Firestore commit failed (${res.status}): ${text}`,
          res.status
        );
      }
      return;
    }

    const CHUNK_SIZE = 400;
    for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
      const chunk = writes.slice(i, i + CHUNK_SIZE);
      const res = await googleFetch(
        this.creds,
        `${this.documentsBaseUrl}:commit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ writes: chunk }),
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new RestApiError(
          `Firestore batch commit failed (${res.status}): ${text}`,
          res.status
        );
      }
    }
  }

  private async rollbackTransaction(transactionToken: string): Promise<void> {
    await googleFetch(this.creds, `${this.documentsBaseUrl}:rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction: transactionToken }),
    }).catch(() => {});
  }

  /**
   * Executes an ACID read-write transaction with automatic retry on contention.
   */
  async runTransaction<T>(
    updateFunction: (tx: RestTransaction) => Promise<T>
  ): Promise<T> {
    const MAX_ATTEMPTS = 5;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const beginRes = await googleFetch(
        this.creds,
        `${this.documentsBaseUrl}:beginTransaction`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ options: { readWrite: {} } }),
        }
      );

      if (!beginRes.ok) {
        const text = await beginRes.text().catch(() => '');
        if (
          attempt < MAX_ATTEMPTS - 1 &&
          (beginRes.status === 409 ||
            beginRes.status === 429 ||
            beginRes.status >= 500)
        ) {
          await new Promise((r) =>
            setTimeout(r, 40 * Math.pow(2, attempt) + Math.random() * 40)
          );
          continue;
        }
        throw new RestApiError(
          `Firestore beginTransaction failed (${beginRes.status}): ${text}`,
          beginRes.status
        );
      }

      const { transaction } = (await beginRes.json()) as {
        transaction: string;
      };
      const tx = new RestTransaction(this, transaction);

      let result: T;
      try {
        result = await updateFunction(tx);
      } catch (err) {
        await this.rollbackTransaction(transaction);
        if (
          err instanceof RestApiError &&
          attempt < MAX_ATTEMPTS - 1 &&
          (err.status === 409 || err.status === 429 || err.status >= 500)
        ) {
          await new Promise((r) =>
            setTimeout(r, 40 * Math.pow(2, attempt) + Math.random() * 40)
          );
          continue;
        }
        throw err;
      }

      if (tx.writes.length === 0) {
        await this.rollbackTransaction(transaction);
        return result;
      }

      try {
        await this.commitWrites(tx.writes, transaction);
        return result;
      } catch (err) {
        await this.rollbackTransaction(transaction);
        if (
          err instanceof RestApiError &&
          attempt < MAX_ATTEMPTS - 1 &&
          (err.status === 409 || err.status === 429 || err.status >= 500)
        ) {
          await new Promise((r) =>
            setTimeout(r, 40 * Math.pow(2, attempt) + Math.random() * 40)
          );
          continue;
        }
        throw err;
      }
    }

    throw new Error('Firestore transaction exceeded maximum retry attempts.');
  }
}

export interface RestUserRecord {
  uid: string;
  email?: string;
  displayName?: string;
  disabled: boolean;
  emailVerified: boolean;
  customClaims?: Record<string, unknown>;
  validSince?: string;
  tokensValidAfterTime?: string;
}

interface IdentityToolkitUser {
  localId?: string;
  email?: string;
  displayName?: string;
  disabled?: boolean;
  emailVerified?: boolean;
  customAttributes?: string;
  validSince?: string;
}

class RestAuthError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'RestAuthError';
    this.code = code;
    this.status = status;
  }
}

function mapIdentityToolkitError(message: string, status: number): string {
  const reason = message.split(':')[0].trim();
  switch (reason) {
    case 'USER_NOT_FOUND':
    case 'EMAIL_NOT_FOUND':
      return 'auth/user-not-found';
    case 'EMAIL_EXISTS':
      return 'auth/email-already-exists';
    case 'INVALID_EMAIL':
      return 'auth/invalid-email';
    case 'WEAK_PASSWORD':
      return 'auth/weak-password';
    case 'USER_DISABLED':
      return 'auth/user-disabled';
    default:
      return status === 404 ? 'auth/user-not-found' : 'auth/identity-toolkit-error';
  }
}

function toRestUserRecord(user: IdentityToolkitUser): RestUserRecord {
  if (!user.localId) {
    throw new Error('Firebase Auth response did not contain a user ID.');
  }

  let customClaims: Record<string, unknown> | undefined;
  if (user.customAttributes) {
    const parsed: unknown = JSON.parse(user.customAttributes);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error('Firebase Auth returned invalid custom user claims.');
    }
    customClaims = parsed as Record<string, unknown>;
  }

  const validSince = user.validSince;
  const validSinceSeconds = Number(validSince);
  return {
    uid: user.localId,
    email: user.email,
    displayName: user.displayName,
    disabled: user.disabled === true,
    emailVerified: user.emailVerified === true,
    customClaims,
    validSince,
    tokensValidAfterTime:
      Number.isFinite(validSinceSeconds) && validSinceSeconds > 0
        ? new Date(validSinceSeconds * 1000).toISOString()
        : undefined,
  };
}

/**
 * Web-standard Firebase Auth REST client compatible with Cloudflare Workers.
 */
export class RestAuth {
  private readonly credentials: FirebaseServiceAccountCredentials;
  private readonly projectId: string;

  constructor(credentials: FirebaseServiceAccountCredentials) {
    this.credentials = credentials;
    this.projectId = credentials.projectId;
  }

  private async request(
    endpoint: string,
    body: object,
    method: 'POST' | 'GET' = 'POST'
  ): Promise<Record<string, unknown>> {
    const response = await googleFetch(
      this.credentials,
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(this.projectId)}/${endpoint}`,
      {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      }
    );

    if (!response.ok) {
      const responseText = await response.text().catch(() => '');
      let message = responseText;
      try {
        const parsed = JSON.parse(responseText) as {
          error?: { message?: string };
        };
        message = parsed.error?.message || responseText;
      } catch {
        // Keep the response text for the error when the API did not return JSON.
      }
      const code = mapIdentityToolkitError(message, response.status);
      throw new RestAuthError(
        code,
        `Firebase Auth ${endpoint} failed (${response.status}): ${message}`,
        response.status
      );
    }

    return (await response.json()) as Record<string, unknown>;
  }

  private async lookup(
    selector: { localId: string } | { email: string }
  ): Promise<RestUserRecord> {
    const body =
      'localId' in selector
        ? { localId: [selector.localId] }
        : { email: [selector.email] };
    const response = await this.request('accounts:lookup', body);
    const users = response.users;
    if (!Array.isArray(users) || users.length === 0) {
      throw new RestAuthError(
        'auth/user-not-found',
        'Firebase Auth user was not found.',
        404
      );
    }
    return toRestUserRecord(users[0] as IdentityToolkitUser);
  }

  /** Cryptographically verifies a Firebase Auth ID JWT token. */
  async verifyIdToken(
    idToken: string,
    checkRevoked = false,
    options?: { revocationCacheTtlMs?: number }
  ): Promise<DecodedFirebaseIdToken> {
    const { payload } = await jwtVerify(idToken, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${this.projectId}`,
      audience: this.projectId,
    });

    if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
      throw new Error('Firebase ID token missing valid sub claim.');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof payload.auth_time === 'number' &&
      payload.auth_time > nowSec + 60
    ) {
      throw new Error('Firebase ID token auth_time is in the future.');
    }

    if (checkRevoked) {
      const ttlMs = options?.revocationCacheTtlMs ?? 0;
      const cache = getAuthRevocationCache();
      const cacheKey = `${this.projectId}:${payload.sub}`;
      const nowMs = Date.now();
      let revocationState = ttlMs > 0 ? cache.get(cacheKey) : undefined;

      if (!revocationState || nowMs - revocationState.checkedAtMs >= ttlMs) {
        const user = await this.getUser(payload.sub);
        revocationState = {
          disabled: user.disabled,
          validSince: Number(user.validSince) || 0,
          checkedAtMs: nowMs,
        };
        if (ttlMs > 0) {
          if (cache.size > 500) {
            cache.clear();
          }
          cache.set(cacheKey, revocationState);
        }
      }

      if (revocationState.disabled) {
        throw new RestAuthError(
          'auth/user-disabled',
          'Firebase Auth user is disabled.',
          403
        );
      }
      if (
        typeof payload.auth_time === 'number' &&
        revocationState.validSince > payload.auth_time
      ) {
        throw new RestAuthError(
          'auth/id-token-revoked',
          'Firebase Auth ID token has been revoked.',
          401
        );
      }
    }

    return {
      ...payload,
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
    };
  }

  invalidateRevocationCache(uid?: string): void {
    const cache = getAuthRevocationCache();
    if (!uid) {
      cache.clear();
      return;
    }
    cache.delete(`${this.projectId}:${uid}`);
  }

  async getUser(uid: string): Promise<RestUserRecord> {
    return this.lookup({ localId: uid });
  }

  async getUserByEmail(email: string): Promise<RestUserRecord> {
    return this.lookup({ email });
  }

  async createUser(properties: {
    uid?: string;
    email?: string;
    password?: string;
    displayName?: string;
    emailVerified?: boolean;
    disabled?: boolean;
  }): Promise<RestUserRecord> {
    const response = await this.request('accounts', {
      ...(properties.uid ? { localId: properties.uid } : {}),
      ...(properties.email ? { email: properties.email } : {}),
      ...(properties.password ? { password: properties.password } : {}),
      ...(properties.displayName
        ? { displayName: properties.displayName }
        : {}),
      ...(properties.emailVerified !== undefined
        ? { emailVerified: properties.emailVerified }
        : {}),
      ...(properties.disabled !== undefined
        ? { disableUser: properties.disabled }
        : {}),
    });
    return toRestUserRecord(response as IdentityToolkitUser);
  }

  async updateUser(
    uid: string,
    properties: {
      email?: string;
      password?: string;
      displayName?: string;
      emailVerified?: boolean;
      disabled?: boolean;
    }
  ): Promise<RestUserRecord> {
    const response = await this.request('accounts:update', {
      localId: uid,
      ...(properties.email !== undefined ? { email: properties.email } : {}),
      ...(properties.password !== undefined
        ? { password: properties.password }
        : {}),
      ...(properties.displayName !== undefined
        ? { displayName: properties.displayName }
        : {}),
      ...(properties.emailVerified !== undefined
        ? { emailVerified: properties.emailVerified }
        : {}),
      ...(properties.disabled !== undefined
        ? { disableUser: properties.disabled }
        : {}),
    });
    this.invalidateRevocationCache(uid);
    return toRestUserRecord(response as IdentityToolkitUser);
  }

  async setCustomUserClaims(
    uid: string,
    customUserClaims: Record<string, unknown> | null
  ): Promise<void> {
    const customAttributes = JSON.stringify(customUserClaims ?? {});
    if (new TextEncoder().encode(customAttributes).length > 1000) {
      throw new RangeError('Firebase custom user claims cannot exceed 1000 bytes.');
    }
    await this.request('accounts:update', {
      localId: uid,
      customAttributes,
    });
  }

  async listUsers(
    maxResults = 1000,
    pageToken?: string
  ): Promise<{ users: RestUserRecord[]; pageToken?: string }> {
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 1000) {
      throw new RangeError('Firebase Auth maxResults must be between 1 and 1000.');
    }
    const params = new URLSearchParams({ maxResults: String(maxResults) });
    if (pageToken) params.set('nextPageToken', pageToken);
    const response = await this.request(
      `accounts:batchGet?${params.toString()}`,
      {},
      'GET'
    );
    const users = response.users;
    if (!Array.isArray(users)) {
      throw new Error('Firebase Auth list users response did not contain users.');
    }
    return {
      users: users.map((user) => toRestUserRecord(user as IdentityToolkitUser)),
      pageToken:
        typeof response.nextPageToken === 'string'
          ? response.nextPageToken
          : undefined,
    };
  }

  async revokeRefreshTokens(uid: string): Promise<void> {
    await this.request('accounts:update', {
      localId: uid,
      validSince: String(Math.floor(Date.now() / 1000)),
    });
    this.invalidateRevocationCache(uid);
  }

  async deleteUser(uid: string): Promise<void> {
    await this.request('accounts:delete', { localId: uid });
    this.invalidateRevocationCache(uid);
  }

  async createCustomToken(
    uid: string,
    additionalClaims?: Record<string, unknown>
  ): Promise<string> {
    if (!uid || uid.length > 128) {
      throw new TypeError('Firebase Auth custom token UID must be 1-128 characters.');
    }
    const claims = additionalClaims ? { claims: additionalClaims } : {};
    if (new TextEncoder().encode(JSON.stringify(claims)).length > 1000) {
      throw new RangeError('Firebase custom token claims cannot exceed 1000 bytes.');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const key = await getCryptoPrivateKey(this.credentials.privateKey);
    return new SignJWT({ uid, ...claims })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(this.credentials.clientEmail)
      .setSubject(this.credentials.clientEmail)
      .setAudience(
        'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit'
      )
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 3600)
      .sign(key);
  }
}

export interface RestStorageFileMetadata {
  name: string;
  contentType?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Lightweight GCS REST file handle compatible with `bucket.file(dest).save(...)`.
 */
export class RestStorageFile {
  readonly name: string;
  private readonly bucketName: string;
  private readonly creds: FirebaseServiceAccountCredentials;

  constructor(
    creds: FirebaseServiceAccountCredentials,
    bucketName: string,
    name: string
  ) {
    this.creds = creds;
    this.bucketName = bucketName;
    this.name = name;
  }

  /** Uploads a binary object with custom metadata using GCS multipart upload. */
  async save(
    data: Uint8Array | Buffer,
    options?: {
      contentType?: string;
      metadata?: {
        contentType?: string;
        metadata?: Record<string, string>;
      };
    }
  ): Promise<void> {
    const contentType =
      options?.contentType ||
      options?.metadata?.contentType ||
      'application/octet-stream';
    const boundary = `jmm_boundary_${crypto.randomUUID()}`;
    const objectMetadata = {
      name: this.name,
      contentType,
      ...(options?.metadata?.metadata
        ? { metadata: options.metadata.metadata }
        : {}),
    };

    const encoder = new TextEncoder();
    const preamble = encoder.encode(
      `--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(objectMetadata)}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`
    );
    const epilogue = encoder.encode(`\r\n--${boundary}--`);
    const binary = data instanceof Uint8Array ? data : new Uint8Array(data);

    const body = new Uint8Array(
      preamble.length + binary.length + epilogue.length
    );
    body.set(preamble, 0);
    body.set(binary, preamble.length);
    body.set(epilogue, preamble.length + binary.length);

    const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucketName)}/o?uploadType=multipart`;
    const res = await googleFetch(this.creds, url, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new RestApiError(
        `Firebase Storage upload failed (${res.status}): ${text}`,
        res.status
      );
    }
  }
}

/**
 * Lightweight GCS REST Bucket handle compatible with `upload/route.ts`.
 */
export class RestStorageBucket {
  readonly name: string;
  private readonly creds: FirebaseServiceAccountCredentials;

  constructor(creds: FirebaseServiceAccountCredentials, name: string) {
    this.creds = creds;
    this.name = name;
  }

  /** Checks whether the GCS bucket exists and is accessible. */
  async exists(): Promise<[boolean]> {
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.name)}`;
    const res = await googleFetch(this.creds, url, { method: 'GET' });
    return [res.ok];
  }

  /** Lists objects in the bucket matching the optional prefix. */
  async getFiles(options?: {
    prefix?: string;
  }): Promise<[Array<{ name: string; metadata: RestStorageFileMetadata }>]> {
    const params = new URLSearchParams({ maxResults: '1000' });
    if (options?.prefix) {
      params.set('prefix', options.prefix);
    }
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.name)}/o?${params.toString()}`;
    const res = await googleFetch(this.creds, url, { method: 'GET' });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new RestApiError(
        `Firebase Storage list failed (${res.status}): ${text}`,
        res.status
      );
    }
    const json = (await res.json()) as {
      items?: Array<{
        name: string;
        contentType?: string;
        metadata?: Record<string, unknown>;
      }>;
    };
    const files = (json.items ?? []).map((item) => ({
      name: item.name,
      metadata: {
        name: item.name,
        contentType: item.contentType,
        metadata: item.metadata,
      },
    }));
    return [files];
  }

  /** Returns a RestStorageFile handle for the given object path. */
  file(destination: string): RestStorageFile {
    return new RestStorageFile(this.creds, this.name, destination);
  }
}

/**
 * Web-standard Cloud Storage client backed by the GCS JSON REST API.
 */
export class RestStorage {
  private readonly creds: FirebaseServiceAccountCredentials;

  constructor(creds: FirebaseServiceAccountCredentials) {
    this.creds = creds;
  }

  bucket(name?: string): RestStorageBucket {
    const resolvedName =
      name ||
      this.creds.storageBucket ||
      `${this.creds.projectId}.firebasestorage.app`;
    return new RestStorageBucket(this.creds, resolvedName);
  }
}

export interface RestAdminApp {
  credentials: FirebaseServiceAccountCredentials;
}
