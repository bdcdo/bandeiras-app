import { getIdentity } from "lakebed/client";
import { useEffect, useState } from "preact/hooks";
import type { ReviewOutcome } from "../shared/srs";

export interface PendingAnswer {
  id: string;
  code: string;
  outcome: ReviewOutcome | "mistake";
  at: number;
  tz: number;
  answerCode?: string;
}

/** Sessões curtas enviam ao sair. Este teto salva sessões longas e mantém keepalive pequeno. */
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

function localKey(owner: string, id: string) {
  return `${PREFIX}${owner}:answer:${id}`;
}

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
    const legacyKey = PREFIX + owner;
    const legacy = JSON.parse(localStorage.getItem(legacyKey) ?? "[]") as PendingAnswer[];
    if (Array.isArray(legacy)) {
      let migrated = true;
      for (const { id, code, outcome, at, tz, answerCode } of legacy) {
        const answer = { id, code, outcome, at, tz, answerCode };
        items.set(id, answer);
        if (!store(owner, answer)) migrated = false;
      }
      if (legacy.length && migrated) localStorage.removeItem(legacyKey);
    }
    const keyPrefix = localKey(owner, "");
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(keyPrefix)) continue;
      const value = localStorage.getItem(key);
      if (!value) continue;
      const answer = JSON.parse(value) as PendingAnswer;
      items.set(answer.id, answer);
    }
  } catch {
    // O envio direto continua disponível quando o navegador bloqueia armazenamento.
  }
}

function removeStored(owner: string, id: string) {
  try {
    localStorage.removeItem(localKey(owner, id));
  } catch {
    // Uma resposta já confirmada pode ser reenviada quando o armazenamento voltar.
  }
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

export function enqueueAnswer(answer: Omit<PendingAnswer, "id" | "at" | "tz">): PendingAnswer {
  const saved = { ...answer, id: answerId(), at: Date.now(), tz: new Date().getTimezoneOffset() };
  items.set(saved.id, saved);
  if (ownerId) store(ownerId, saved);
  else volatile.add(saved.id);
  emit();
  if (volatile.size || items.size >= BATCH_SIZE) void flushOutbox();
  return saved;
}

/** Descarta apenas respostas anteriores ao reset confirmado para esta conta. */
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

/** Envia no máximo um lote por requisição e só remove após confirmação do servidor. */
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
  void sending.finally(() => {
    if (inFlight === sending) inFlight = undefined;
  });
  return sending;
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
        body: JSON.stringify({ ownerId: user, answers: batch }),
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
    if (document.visibilityState === "hidden") void flushOutbox();
    else if (items.size) void flushOutbox();
  });
  window.addEventListener("pagehide", () => void flushOutbox());
  window.addEventListener("online", () => {
    retryAt = 0;
    void flushOutbox();
  });
  window.addEventListener("storage", (event) => {
    if (!ownerId || !event.key) return;
    const prefix = localKey(ownerId, "");
    if (!event.key.startsWith(prefix)) return;
    const id = event.key.slice(prefix.length);
    if (event.newValue) items.set(id, JSON.parse(event.newValue) as PendingAnswer);
    else {
      const answer = items.get(id);
      if (answer && !volatile.has(id)) {
        items.delete(id);
        confirmed.set(id, answer);
      }
    }
    emit();
  });
}
