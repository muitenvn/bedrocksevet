import { initializeApp } from '@firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from '@firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { BedrockChannel } from '../../server/types';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file'];

export const googleProvider = new GoogleAuthProvider();
for (const scope of DRIVE_SCOPES) {
  googleProvider.addScope(scope);
}
export { onAuthStateChanged, type User };

// In-memory only OAuth access token cache for Google Drive (never persisted to localStorage/sessionStorage)
let cachedDriveAccessToken: string | null = null;
let cachedDriveTokenExpiresAt = 0;
const driveTokenListeners = new Set<(connected: boolean) => void>();

function notifyDriveTokenListeners(): void {
  const connected = Boolean(getDriveAccessToken());
  for (const fn of driveTokenListeners) {
    fn(connected);
  }
}

export function getDriveAccessToken(): string | null {
  if (!cachedDriveAccessToken) return null;
  if (cachedDriveTokenExpiresAt > 0 && Date.now() >= cachedDriveTokenExpiresAt) {
    cachedDriveAccessToken = null;
    cachedDriveTokenExpiresAt = 0;
    return null;
  }
  return cachedDriveAccessToken;
}

export function clearDriveAccessToken(): void {
  cachedDriveAccessToken = null;
  cachedDriveTokenExpiresAt = 0;
  notifyDriveTokenListeners();
}

export function subscribeDriveTokenChanges(listener: (connected: boolean) => void): () => void {
  driveTokenListeners.add(listener);
  return () => {
    driveTokenListeners.delete(listener);
  };
}

// Automatically clear in-memory Drive token when Firebase user signs out
onAuthStateChanged(auth, (user) => {
  if (!user && cachedDriveAccessToken) {
    clearDriveAccessToken();
  }
});

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreTimestampLike {
  toDate: () => Date;
}

export interface ServerCloudProfile {
  id: string;
  ownerId: string;
  serverId: string;
  name: string;
  channel: BedrockChannel;
  gamemode: 'survival' | 'creative' | 'adventure';
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
  maxPlayers: number;
  allowCheats: boolean;
  levelSeed: string;
  port: number;
  notes: string;
  createdAt?: FirestoreTimestampLike | null;
  updatedAt?: FirestoreTimestampLike | null;
}

export interface CommandMacro {
  id: string;
  ownerId: string;
  name: string;
  category: 'world' | 'items' | 'players' | 'admin';
  description: string;
  commands: string[];
  createdAt?: FirestoreTimestampLike | null;
  updatedAt?: FirestoreTimestampLike | null;
}

export interface ActivityLog {
  id: string;
  ownerId: string;
  serverId: string;
  action: string;
  summary: string;
  createdAt?: FirestoreTimestampLike | null;
}

export async function signInWithGoogle() {
  const result = await signInWithPopup(auth, googleProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (credential?.accessToken) {
    cachedDriveAccessToken = credential.accessToken;
    cachedDriveTokenExpiresAt = Date.now() + 55 * 60 * 1000;
    notifyDriveTokenListeners();
  }
  return result;
}

export async function connectGoogleDrive(): Promise<{ user: User; accessToken: string }> {
  const driveProvider = new GoogleAuthProvider();
  for (const scope of DRIVE_SCOPES) {
    driveProvider.addScope(scope);
  }
  driveProvider.setCustomParameters({ prompt: 'consent select_account' });
  const result = await signInWithPopup(auth, driveProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Không nhận được quyền truy cập Google Drive từ Google. Vui lòng thử lại.');
  }
  cachedDriveAccessToken = credential.accessToken;
  cachedDriveTokenExpiresAt = Date.now() + 55 * 60 * 1000;
  notifyDriveTokenListeners();
  return { user: result.user, accessToken: credential.accessToken };
}

export async function signOutFirebase() {
  clearDriveAccessToken();
  return signOut(auth);
}

// --- Lightweight Official Firestore REST API v1 Client ---
// Uses Google's official Firestore REST endpoint with the user's real Firebase Auth ID token
// (enforces the exact deployed firestore.rules without shipping the 85MB @firebase/firestore SDK).

const PROJECT_ID = firebaseConfig.projectId;
const DATABASE_ID =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-bedrockhostweb-ab3eb5ce-1d82-4348-9e2e-91f60d77fdd8';
const DB_RESOURCE_PATH = `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/${DB_RESOURCE_PATH}`;

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_SERVER_ID_REGEX = /^[a-z0-9][a-z0-9-_]{1,31}$/;

type RefreshListener = () => void;
const collectionListeners: Record<string, Set<RefreshListener>> = {
  serverConfigs: new Set(),
  commandMacros: new Set(),
  activityLogs: new Set(),
};

function notifyCollection(col: 'serverConfigs' | 'commandMacros' | 'activityLogs'): void {
  for (const fn of collectionListeners[col]) {
    fn();
  }
}

function makeSafeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const id = `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
  return id.slice(0, 64);
}

interface FirestoreRestValue {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
  arrayValue?: { values?: FirestoreRestValue[] };
}

interface FirestoreRestDoc {
  name: string;
  fields?: Record<string, FirestoreRestValue>;
}

function parseTimestamp(val?: FirestoreRestValue): FirestoreTimestampLike | null {
  if (!val?.timestampValue) return null;
  const iso = val.timestampValue;
  return { toDate: () => new Date(iso) };
}

function strVal(v?: FirestoreRestValue): string {
  return typeof v?.stringValue === 'string' ? v.stringValue : '';
}

function intVal(v?: FirestoreRestValue, fallback = 0): number {
  const n = Number(v?.integerValue);
  return Number.isFinite(n) ? n : fallback;
}

function boolVal(v?: FirestoreRestValue, fallback = false): boolean {
  return typeof v?.booleanValue === 'boolean' ? v.booleanValue : fallback;
}

function docIdFromName(name: string): string {
  const parts = name.split('/');
  return parts[parts.length - 1] || '';
}

async function firestoreRequest<T>(
  url: string,
  init: RequestInit,
  operationType: OperationType,
  path: string
): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Vui lòng đăng nhập Google để đồng bộ với Firebase.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let json: unknown = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { error: { message: text } };
    }
  }
  if (!res.ok) {
    const errMsg =
      typeof json === 'object' &&
      json &&
      'error' in json &&
      typeof (json as { error?: { message?: string } }).error?.message === 'string'
        ? (json as { error: { message: string } }).error.message
        : `Lỗi Firebase (${operationType} ${path}: HTTP ${res.status})`;
    throw new Error(errMsg);
  }
  return json as T;
}

async function runOwnerQuery(
  collectionId: string,
  uid: string,
  orderByField: string,
  maxItems: number
): Promise<FirestoreRestDoc[]> {
  const rows = await firestoreRequest<Array<{ document?: FirestoreRestDoc }>>(
    `${FIRESTORE_BASE}:runQuery`,
    {
      method: 'POST',
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'ownerId' },
              op: 'EQUAL',
              value: { stringValue: uid },
            },
          },
          orderBy: [{ field: { fieldPath: orderByField }, direction: 'DESCENDING' }],
          limit: maxItems,
        },
      }),
    },
    OperationType.LIST,
    collectionId
  );

  return rows.map((r) => r.document).filter((d): d is FirestoreRestDoc => Boolean(d?.name));
}

async function createDocWithServerTimestamps(
  collectionId: string,
  docId: string,
  fields: Record<string, FirestoreRestValue>,
  timestampFields: string[]
): Promise<void> {
  const docName = `${DB_RESOURCE_PATH}/${collectionId}/${docId}`;
  await firestoreRequest(
    `${FIRESTORE_BASE}:commit`,
    {
      method: 'POST',
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields,
            },
            updateTransforms: timestampFields.map((fieldPath) => ({
              fieldPath,
              setToServerValue: 'REQUEST_TIME',
            })),
          },
        ],
      }),
    },
    OperationType.CREATE,
    `${collectionId}/${docId}`
  );
}

async function deleteFirestoreDoc(collectionId: string, docId: string): Promise<void> {
  await firestoreRequest(
    `${FIRESTORE_BASE}/${collectionId}/${encodeURIComponent(docId)}`,
    { method: 'DELETE' },
    OperationType.DELETE,
    `${collectionId}/${docId}`
  );
}

function makePolledSubscription<T>(
  collectionId: 'serverConfigs' | 'commandMacros' | 'activityLogs',
  fetcher: () => Promise<T[]>,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void
): () => void {
  let active = true;
  const load = () => {
    void fetcher()
      .then((items) => {
        if (active) onData(items);
      })
      .catch((err) => {
        if (active) onError?.(err instanceof Error ? err : new Error(String(err)));
      });
  };

  collectionListeners[collectionId].add(load);
  load();
  const timer = window.setInterval(load, 25000);

  return () => {
    active = false;
    collectionListeners[collectionId].delete(load);
    window.clearInterval(timer);
  };
}

export function subscribeServerCloudProfiles(
  uid: string,
  onData: (items: ServerCloudProfile[]) => void,
  onError?: (err: Error) => void
): () => void {
  return makePolledSubscription(
    'serverConfigs',
    async () => {
      const docs = await runOwnerQuery('serverConfigs', uid, 'updatedAt', 50);
      return docs.map((d) => {
        const f = d.fields || {};
        return {
          id: docIdFromName(d.name),
          ownerId: strVal(f.ownerId),
          serverId: strVal(f.serverId),
          name: strVal(f.name),
          channel: (strVal(f.channel) === 'preview' ? 'preview' : 'release') as BedrockChannel,
          gamemode: (['survival', 'creative', 'adventure'].includes(strVal(f.gamemode))
            ? strVal(f.gamemode)
            : 'survival') as 'survival' | 'creative' | 'adventure',
          difficulty: (['peaceful', 'easy', 'normal', 'hard'].includes(strVal(f.difficulty))
            ? strVal(f.difficulty)
            : 'normal') as 'peaceful' | 'easy' | 'normal' | 'hard',
          maxPlayers: intVal(f.maxPlayers, 10),
          allowCheats: boolVal(f.allowCheats, true),
          levelSeed: strVal(f.levelSeed),
          port: intVal(f.port, 19132),
          notes: strVal(f.notes),
          createdAt: parseTimestamp(f.createdAt),
          updatedAt: parseTimestamp(f.updatedAt),
        };
      });
    },
    onData,
    onError
  );
}

export async function saveServerCloudProfile(input: {
  serverId: string;
  name: string;
  channel: BedrockChannel;
  gamemode: 'survival' | 'creative' | 'adventure';
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
  maxPlayers: number;
  allowCheats: boolean;
  levelSeed: string;
  port: number;
  notes: string;
}): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Vui lòng đăng nhập Google để lưu cấu hình lên Firebase.');

  const cleanServerId = input.serverId.trim().toLowerCase();
  if (!VALID_SERVER_ID_REGEX.test(cleanServerId)) {
    throw new Error('Mã máy chủ không hợp lệ để lưu lên đám mây.');
  }

  const docId = makeSafeDocId(`srv_${cleanServerId}`);
  await createDocWithServerTimestamps(
    'serverConfigs',
    docId,
    {
      ownerId: { stringValue: user.uid },
      serverId: { stringValue: cleanServerId },
      name: { stringValue: input.name.trim().slice(0, 64) || cleanServerId },
      channel: { stringValue: input.channel === 'preview' ? 'preview' : 'release' },
      gamemode: {
        stringValue: ['survival', 'creative', 'adventure'].includes(input.gamemode)
          ? input.gamemode
          : 'survival',
      },
      difficulty: {
        stringValue: ['peaceful', 'easy', 'normal', 'hard'].includes(input.difficulty)
          ? input.difficulty
          : 'normal',
      },
      maxPlayers: {
        integerValue: String(Math.max(1, Math.min(100, Math.floor(Number(input.maxPlayers) || 10)))),
      },
      allowCheats: { booleanValue: Boolean(input.allowCheats) },
      levelSeed: { stringValue: input.levelSeed.trim().slice(0, 64) },
      port: {
        integerValue: String(Math.max(1024, Math.min(65530, Math.floor(Number(input.port) || 19132)))),
      },
      notes: { stringValue: input.notes.trim().slice(0, 500) },
    },
    ['createdAt', 'updatedAt']
  );

  notifyCollection('serverConfigs');
  return docId;
}

export async function deleteServerCloudProfile(configId: string): Promise<void> {
  if (!VALID_ID_REGEX.test(configId)) throw new Error('Mã cấu hình không hợp lệ.');
  await deleteFirestoreDoc('serverConfigs', configId);
  notifyCollection('serverConfigs');
}

export function subscribeCommandMacros(
  uid: string,
  onData: (items: CommandMacro[]) => void,
  onError?: (err: Error) => void
): () => void {
  return makePolledSubscription(
    'commandMacros',
    async () => {
      const docs = await runOwnerQuery('commandMacros', uid, 'updatedAt', 50);
      return docs.map((d) => {
        const f = d.fields || {};
        const cmdValues = f.commands?.arrayValue?.values || [];
        return {
          id: docIdFromName(d.name),
          ownerId: strVal(f.ownerId),
          name: strVal(f.name),
          category: (['world', 'items', 'players', 'admin'].includes(strVal(f.category))
            ? strVal(f.category)
            : 'admin') as CommandMacro['category'],
          description: strVal(f.description),
          commands: cmdValues.map((v) => strVal(v)).filter(Boolean),
          createdAt: parseTimestamp(f.createdAt),
          updatedAt: parseTimestamp(f.updatedAt),
        };
      });
    },
    onData,
    onError
  );
}

export async function createCommandMacro(input: {
  name: string;
  category: 'world' | 'items' | 'players' | 'admin';
  description: string;
  commands: string[];
}): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Vui lòng đăng nhập Google để lưu Macro lên Firebase.');

  const cleanedCommands = input.commands
    .map((c) => c.replace(/[\r\n]+/g, ' ').trim().slice(0, 256))
    .filter((c) => c.length > 0)
    .slice(0, 20);

  if (cleanedCommands.length === 0) {
    throw new Error('Macro cần ít nhất 1 lệnh hợp lệ.');
  }

  const docId = makeSafeDocId('macro');
  await createDocWithServerTimestamps(
    'commandMacros',
    docId,
    {
      ownerId: { stringValue: user.uid },
      name: { stringValue: input.name.trim().slice(0, 64) || 'Macro mới' },
      category: {
        stringValue: ['world', 'items', 'players', 'admin'].includes(input.category)
          ? input.category
          : 'admin',
      },
      description: { stringValue: input.description.trim().slice(0, 240) },
      commands: {
        arrayValue: {
          values: cleanedCommands.map((cmd) => ({ stringValue: cmd })),
        },
      },
    },
    ['createdAt', 'updatedAt']
  );

  notifyCollection('commandMacros');
  return docId;
}

export async function deleteCommandMacro(macroId: string): Promise<void> {
  if (!VALID_ID_REGEX.test(macroId)) throw new Error('Mã macro không hợp lệ.');
  await deleteFirestoreDoc('commandMacros', macroId);
  notifyCollection('commandMacros');
}

export function subscribeActivityLogs(
  uid: string,
  onData: (items: ActivityLog[]) => void,
  onError?: (err: Error) => void
): () => void {
  return makePolledSubscription(
    'activityLogs',
    async () => {
      const docs = await runOwnerQuery('activityLogs', uid, 'createdAt', 30);
      return docs.map((d) => {
        const f = d.fields || {};
        return {
          id: docIdFromName(d.name),
          ownerId: strVal(f.ownerId),
          serverId: strVal(f.serverId),
          action: strVal(f.action),
          summary: strVal(f.summary),
          createdAt: parseTimestamp(f.createdAt),
        };
      });
    },
    onData,
    onError
  );
}

export async function logCloudActivity(
  serverId: string,
  action: string,
  summary: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const cleanServerId =
    serverId.toLowerCase().replace(/[^a-z0-9-_]/g, '').slice(0, 32) || 'panel';
  const docId = makeSafeDocId('log');
  await createDocWithServerTimestamps(
    'activityLogs',
    docId,
    {
      ownerId: { stringValue: user.uid },
      serverId: { stringValue: cleanServerId },
      action: { stringValue: action.trim().slice(0, 48) || 'event' },
      summary: { stringValue: summary.trim().slice(0, 240) || action },
    },
    ['createdAt']
  );
  notifyCollection('activityLogs');
}
