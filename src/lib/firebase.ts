import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { BedrockChannel } from '../../server/types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signOutFirebase() {
  return signOut(auth);
}

// --- Blueprint-Synchronized Entities ---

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
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CommandMacro {
  id: string;
  ownerId: string;
  name: string;
  category: 'world' | 'items' | 'players' | 'admin';
  description: string;
  commands: string[];
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ActivityLog {
  id: string;
  ownerId: string;
  serverId: string;
  action: string;
  summary: string;
  createdAt?: Timestamp | null;
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_SERVER_ID_REGEX = /^[a-z0-9][a-z0-9-_]{1,31}$/;

function makeSafeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const id = `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
  return id.slice(0, 64);
}

export function subscribeServerCloudProfiles(
  uid: string,
  onData: (items: ServerCloudProfile[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const colPath = 'serverConfigs';
  const q = query(
    collection(db, colPath),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc'),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: ServerCloudProfile[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<ServerCloudProfile, 'id'>),
      }));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, colPath);
      } catch (e) {
        onError?.(e instanceof Error ? e : new Error(String(e)));
      }
    }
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
  const docPath = `serverConfigs/${docId}`;
  const payload = {
    ownerId: user.uid,
    serverId: cleanServerId,
    name: input.name.trim().slice(0, 64) || cleanServerId,
    channel: input.channel === 'preview' ? 'preview' : 'release',
    gamemode: ['survival', 'creative', 'adventure'].includes(input.gamemode)
      ? input.gamemode
      : 'survival',
    difficulty: ['peaceful', 'easy', 'normal', 'hard'].includes(input.difficulty)
      ? input.difficulty
      : 'normal',
    maxPlayers: Math.max(1, Math.min(100, Math.floor(Number(input.maxPlayers) || 10))),
    allowCheats: Boolean(input.allowCheats),
    levelSeed: input.levelSeed.trim().slice(0, 64),
    port: Math.max(1024, Math.min(65530, Math.floor(Number(input.port) || 19132))),
    notes: input.notes.trim().slice(0, 500),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'serverConfigs', docId), payload);
    return docId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function deleteServerCloudProfile(configId: string): Promise<void> {
  if (!VALID_ID_REGEX.test(configId)) throw new Error('Mã cấu hình không hợp lệ.');
  const docPath = `serverConfigs/${configId}`;
  try {
    await deleteDoc(doc(db, 'serverConfigs', configId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export function subscribeCommandMacros(
  uid: string,
  onData: (items: CommandMacro[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const colPath = 'commandMacros';
  const q = query(
    collection(db, colPath),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc'),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: CommandMacro[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<CommandMacro, 'id'>),
      }));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, colPath);
      } catch (e) {
        onError?.(e instanceof Error ? e : new Error(String(e)));
      }
    }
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
  const docPath = `commandMacros/${docId}`;
  const payload = {
    ownerId: user.uid,
    name: input.name.trim().slice(0, 64) || 'Macro mới',
    category: ['world', 'items', 'players', 'admin'].includes(input.category)
      ? input.category
      : 'admin',
    description: input.description.trim().slice(0, 240),
    commands: cleanedCommands,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'commandMacros', docId), payload);
    return docId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function deleteCommandMacro(macroId: string): Promise<void> {
  if (!VALID_ID_REGEX.test(macroId)) throw new Error('Mã macro không hợp lệ.');
  const docPath = `commandMacros/${macroId}`;
  try {
    await deleteDoc(doc(db, 'commandMacros', macroId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export function subscribeActivityLogs(
  uid: string,
  onData: (items: ActivityLog[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const colPath = 'activityLogs';
  const q = query(
    collection(db, colPath),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(30)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: ActivityLog[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<ActivityLog, 'id'>),
      }));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, colPath);
      } catch (e) {
        onError?.(e instanceof Error ? e : new Error(String(e)));
      }
    }
  );
}

export async function logCloudActivity(
  serverId: string,
  action: string,
  summary: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const cleanServerId = serverId.toLowerCase().replace(/[^a-z0-9-_]/g, '').slice(0, 32) || 'panel';
  const docId = makeSafeDocId('log');
  const docPath = `activityLogs/${docId}`;
  try {
    await setDoc(doc(db, 'activityLogs', docId), {
      ownerId: user.uid,
      serverId: cleanServerId,
      action: action.trim().slice(0, 48) || 'event',
      summary: summary.trim().slice(0, 240) || action,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}
