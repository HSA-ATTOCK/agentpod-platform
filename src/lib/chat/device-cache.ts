"use client";

import type { ChatItem, Conversation } from "@/types/chat";

/**
 * A small copy of your recent chats on this device, so Ask Baba shows them instantly when it opens
 * (the real data then loads from the server and replaces it). Only chat titles and the latest
 * messages of chats you opened are kept, per person and workspace. Cleared when you sign out, and
 * when someone else signs in on this device.
 */

const DB_NAME = "baba-device";
const STORE = "kv";
const OWNER_KEY = "owner";
const LAST_LIST_KEY = "last-list";
/** Chats in the saved list, chats whose messages are kept, and messages kept per chat. */
const MAX_CHATS = 50;
const MAX_CHATS_WITH_MESSAGES = 20;
const MAX_ITEMS = 100;
const MAX_CHAT_BYTES = 300_000;

export type CachedChatTitle = Pick<Conversation, "id" | "title" | "updatedAt">;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  dbPromise ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        const db = request.result;
        // Another tab deleting the database (sign out) must not be blocked by this one
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null); // private browsing in some browsers
    }
  });
  return dbPromise;
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest | void): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined);
        try {
          const tx = db.transaction(STORE, mode);
          const request = action(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(request ? (request.result as T) : undefined);
          tx.onerror = () => resolve(undefined);
          tx.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

const get = <T>(key: string) => run<T>("readonly", (store) => store.get(key));
const set = (key: string, value: unknown) => run("readwrite", (store) => void store.put(value, key));
const remove = (key: string) => run("readwrite", (store) => void store.delete(key));

const listKey = (userId: string, workspaceId: string) => `list:${userId}:${workspaceId}`;
const chatKey = (userId: string, workspaceId: string, id: string) => `chat:${userId}:${workspaceId}:${id}`;
const indexKey = (userId: string, workspaceId: string) => `chats:${userId}:${workspaceId}`;

/** Forgets everything if this device's copy belongs to someone else, then marks it as theirs. */
export async function claimDeviceCache(userId: string) {
  const owner = await get<string>(OWNER_KEY);
  if (owner && owner !== userId) await clearDeviceCache();
  if (owner !== userId) await set(OWNER_KEY, userId);
}

/** Deletes the whole copy (signing out). Resolves within `timeoutMs` even if the browser is slow. */
export function clearDeviceCache(timeoutMs = 1500): Promise<void> {
  const done = new Promise<void>((resolve) => {
    if (typeof indexedDB === "undefined") return resolve();
    void openDb().then((db) => {
      db?.close();
      dbPromise = null;
      try {
        const request = indexedDB.deleteDatabase(DB_NAME);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      } catch {
        resolve();
      }
    });
  });
  return Promise.race([done, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
}

export function saveChatList(userId: string, workspaceId: string, conversations: Conversation[]) {
  const titles: CachedChatTitle[] = conversations
    .filter((c) => !c.isSample)
    .slice(0, MAX_CHATS)
    .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
  void set(listKey(userId, workspaceId), titles);
  void set(LAST_LIST_KEY, { userId, workspaceId, titles });
}

/** The chat titles last shown on this device (for the loading screen), if they're the owner's. */
export async function readLastChatList(): Promise<CachedChatTitle[] | null> {
  const [owner, last] = await Promise.all([get<string>(OWNER_KEY), get<{ userId: string; titles: CachedChatTitle[] }>(LAST_LIST_KEY)]);
  if (!owner || !last || last.userId !== owner || !Array.isArray(last.titles)) return null;
  return last.titles;
}

/** Keeps the latest messages of a chat (trimmed to stay small). */
export async function saveChatItems(userId: string, workspaceId: string, conversationId: string, items: ChatItem[]) {
  let kept = items.slice(-MAX_ITEMS);
  while (kept.length > 1 && JSON.stringify(kept).length > MAX_CHAT_BYTES) kept = kept.slice(Math.ceil(kept.length / 4));
  await set(chatKey(userId, workspaceId, conversationId), kept);
  // Most recently opened first; the oldest chats beyond the limit are forgotten
  const index = ((await get<string[]>(indexKey(userId, workspaceId))) ?? []).filter((id) => id !== conversationId);
  index.unshift(conversationId);
  const dropped = index.splice(MAX_CHATS_WITH_MESSAGES);
  await Promise.all(dropped.map((id) => remove(chatKey(userId, workspaceId, id))));
  await set(indexKey(userId, workspaceId), index);
}

export async function readChatItems(userId: string, workspaceId: string, conversationId: string): Promise<ChatItem[] | null> {
  const [owner, items] = await Promise.all([get<string>(OWNER_KEY), get<ChatItem[]>(chatKey(userId, workspaceId, conversationId))]);
  if (owner !== userId || !Array.isArray(items) || items.length === 0) return null;
  return items;
}

export function forgetChat(userId: string, workspaceId: string, conversationId: string) {
  void remove(chatKey(userId, workspaceId, conversationId));
}
