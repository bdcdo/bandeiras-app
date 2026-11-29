import { getIdentity } from "lakebed/client";
import { useEffect, useState } from "preact/hooks";
import type { CardTuple, ReviewOutcome } from "../shared/srs";

export interface PendingAnswer {
  id: string;
  code: string;
  outcome: ReviewOutcome | "mistake" | "reset";
  at: number;
  tz: number;
  day?: string;
  card?: CardTuple | null;
  answerCode?: string;
}

const BATCH_SIZE = 48;
const PREFIX = "bandeiras:v1:outbox:";
const items = new Map<string, PendingAnswer>();
const confirmed = new Map<string, PendingAnswer>();
const volatile = new Set<string>();
const listeners = new Set<() => void>();

let ownerId: string | null = null;
let signedIn = false;
let inFlight: Promise<boolean> | undefined;
let retryAt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

const localKey = (owner: string, id: string) => `${PREFIX}${owner}:answer:${id}`;

function store(owner: string, answer: PendingAnswer) {
  try {
    localStorage.setItem(localKey(owner, answer.id), JSON.stringify(answer));
    volatile.delete(answer.id);
    return true;
  } catch {
    volatile.add(answer.id);
    return false;
  }
}

function readStored(owner: string) {
  try {
    const keyPrefix = localKey(owner, "");
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(keyPrefix)) continue;
      const value = localStorage.getItem(key);
      if (!value) continue;
      const answer = JSON.parse(value) as PendingAnswer;
      items.set(answer.id, answer);
    }
  } catch {}
}

function removeStored(owner: string, id: string) {
  try { localStorage.removeItem(localKey(owner, id)); } catch {}
}

function emit() {
  for (const listener of listeners) listener();
}

export function bindOutbox(user: string | null, account: boolean) {
  signedIn = account;
  if (user === ownerId) return;
  ownerId = user;
  inFlight = undefined;
  retryAt = 0;
  clearTimeout(retryTimer);
  items.clear();
  confirmed.clear();
  volatile.clear();
  if (user) readStored(user);
  emit();
  if (items.size) void flushOutbox();
}

function answerId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

export function enqueueAnswer(answer: Omit<PendingAnswer, "id" | "at" | "tz" | "day"> & { at?: number }): PendingAnswer {
  const at = answer.at ?? Date.now();
  const tz = new Date().getTimezoneOffset();
  const day = new Date(at - tz * 60_000).toISOString().slice(0, 10);
  const saved = { ...answer, id: answerId(), at, tz, day };
  items.set(saved.id, saved);
  if (ownerId) store(ownerId, saved);
  else volatile.add(saved.id);
  emit();
  if (volatile.size || items.size >= BATCH_SIZE) void flushOutbox();
  return saved;
}

export function clearOutbox(user: string, before: number) {
  if (ownerId !== user) return;
  for (const [id, answer] of items) {
    if (answer.at > before) continue;
    removeStored(user, id);
    items.delete(id);
    volatile.delete(id);
  }
  for (const [id, answer] of confirmed) {
    if (answer.at <= before) confirmed.delete(id);
  }
  emit();
}

export function forgetConfirmed(appliedIds: string) {
  let changed = false;
  for (const id of appliedIds.split(",")) {
    if (confirmed.delete(id)) changed = true;
  }
  if (changed) emit();
}

export function flushOutbox(): Promise<boolean> {
  if (!items.size) return Promise.resolve(true);
  if (inFlight) return inFlight;

  const user = ownerId;
  const identity = signedIn ? getIdentity() : undefined;
  if (!user || (signedIn && (!identity?.token || identity.expired)) || Date.now() < retryAt) {
    return Promise.resolve(false);
  }

  const sending = send(user, identity?.token);
  inFlight = sending;
  void sending.finally(() => { if (inFlight === sending) inFlight = undefined; });
  return sending;
}

function packBatch(owner: string, batch: PendingAnswer[]) {
  const cards: Record<string, CardTuple | null> = {};
  const errs: string[] = [];
  let reviews = 0;
  let correct = 0;
  let day = "";
  let maxAt = 0;
  for (const a of batch) {
    if (a.at > maxAt) maxAt = a.at;
    if (a.day && a.day > day) day = a.day;
    if (a.outcome === "reset") {
      cards[a.code] = null;
      continue;
    }
    if (a.outcome === "mistake" || a.outcome === "wrong") {
      const ans = a.answerCode && /^[a-z]{2}$/.test(a.answerCode) ? a.answerCode : "--";
      errs.push(a.code + ans + Math.round(a.at).toString(36));
    }
    if (a.outcome === "mistake") continue;
    if (a.card) cards[a.code] = a.card;
    if (a.outcome !== "introduced") {
      reviews++;
      if (a.outcome !== "wrong") correct++;
    }
  }
  return { ownerId: owner, ids: batch.map((a) => a.id), cards, mistakes: errs.join("|"), day, reviews, correct, maxAt };
}

async function send(user: string, token?: string): Promise<boolean> {
  try {
    while (items.size && ownerId === user) {
      const batch = [...items.values()].sort((a, b) => a.at - b.at).slice(0, BATCH_SIZE);
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (token) headers["X-Lakebed-Token"] = token;
      const url = new URL("/api/answers", location.href);
      const localGuest = new URLSearchParams(location.search).get("lakebed_guest");
      if (localGuest && ["localhost", "127.0.0.1"].includes(url.hostname)) url.searchParams.set("lakebed_guest", localGuest);
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(packBatch(user, batch)),
        credentials: "same-origin",
        keepalive: true
      });
      if (!response.ok) {
        if (response.status === 429) {
          const seconds = Number(response.headers.get("Retry-After"));
          if (ownerId === user && seconds > 0) retryAt = Date.now() + seconds * 1000;
        }
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as { ids?: string[] };
      const acknowledged = new Set(data.ids ?? []);
      let removed = 0;
      for (const answer of batch) {
        if (!acknowledged.has(answer.id)) continue;
        removed++;
        removeStored(user, answer.id);
        if (ownerId !== user || !items.delete(answer.id)) continue;
        volatile.delete(answer.id);
        confirmed.set(answer.id, answer);
      }
      if (ownerId === user) emit();
      if (removed !== batch.length) throw new Error("Lote incompleto");
    }
    return ownerId === user;
  } catch {
    if (ownerId === user && document.visibilityState === "visible") {
      retryAt = Math.max(retryAt, Date.now() + 60_000);
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => void flushOutbox(), retryAt - Date.now());
    }
    return false;
  }
}

export function usePendingAnswers(user: string | null) {
  const snapshot = () => user === ownerId
    ? { answers: [...confirmed.values(), ...items.values()], atRisk: volatile.size > 0 }
    : { answers: [], atRisk: false };
  const [value, setValue] = useState(() => ({ user, ...snapshot() }));
  useEffect(() => {
    const update = () => setValue({ user, ...snapshot() });
    listeners.add(update);
    update();
    return () => { listeners.delete(update); };
  }, [user]);
  return value.user === user ? value : { answers: [], atRisk: false };
}

if (typeof window !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" || items.size) void flushOutbox();
  });
  window.addEventListener("pagehide", () => void flushOutbox());
  window.addEventListener("online", () => {
    retryAt = 0;
    void flushOutbox();
  });
}
