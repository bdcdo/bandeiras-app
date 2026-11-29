import { useAuth } from "lakebed/client";
import { useEffect, useMemo } from "preact/hooks";
import { applyStudyAnswer, cardPhase, computeLocalDay, isConsecutiveDay, parseCardsJson, type CardsMap } from "../shared/srs";
import { decodeMistakes, recentMistakes } from "../shared/mistake-log";
import { summarizeConfusions } from "../shared/mistakes";
import { client } from "./api";
import { forgetConfirmed, usePendingAnswers, type PendingAnswer } from "./outbox";

/**
 * Cópia local (por pessoa, neste navegador) do último resultado das consultas. A tela abre
 * na hora com ela e é substituída pelo dado do servidor assim que ele chega. Sem armazenamento
 * disponível (aba anônima, bloqueio), tudo funciona igual, só sem o atalho.
 */
// v3: servidor envia cardsJson bruto e o cliente calcula FSRS/fases.
const PREFIX = "bandeiras:v3";

export function readLocal<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

export function writeLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // armazenamento cheio ou bloqueado: segue sem cache
  }
}

export function removeLocal(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignora
  }
}

/** Chave local por pessoa; null enquanto a sessão não é conhecida. */
export function useLocalKey(name: string): string | null {
  const auth = useAuth();
  return auth.userId ? `${PREFIX}:${name}:${auth.userId}` : null;
}

function useCached<T>(name: string, live: T | undefined): T | undefined {
  const key = useLocalKey(name);
  const cached = useMemo(() => (key ? readLocal<T>(key) : undefined), [key]);
  useEffect(() => {
    if (key && live !== undefined) writeLocal(key, live);
  }, [key, live]);
  return live ?? cached;
}

export type RawAppState = NonNullable<ReturnType<typeof useLiveState>>;
export type AppState = Omit<RawAppState, "cardsJson"> & { cards: CardsMap };
function useLiveState() {
  return client.useQuery("getState");
}

const friendClaimTried = new Set<string>();

/**
 * Progresso da pessoa: do servidor quando chega, da cópia local enquanto isso, já somando as
 * respostas que ainda estão na fila de envio. Assim a tela nunca "volta atrás" enquanto o lote
 * não foi gravado.
 */
export function useAppState() {
  const auth = useAuth();
  const live = useLiveState();
  const base = useCached("state", live);
  const claimFriendGuest = client.useMutation("claimFriendGuest");
  const { answers } = usePendingAnswers(auth.userId ?? null);
  useEffect(() => {
    if (base?.appliedIds) forgetConfirmed(base.appliedIds);
  }, [base, answers]);
  useEffect(() => {
    if (!auth.isSignedIn || !auth.userId || !live || friendClaimTried.has(auth.userId)) return;
    const norm = (live.displayName ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (!/\b(joao|gabriel)\b/.test(norm)) return;
    friendClaimTried.add(auth.userId);
    void claimFriendGuest().catch(() => friendClaimTried.delete(auth.userId!));
  }, [auth.isSignedIn, auth.userId, live, claimFriendGuest]);
  return useMemo(() => (base ? withPending(base, answers) : base), [base, answers]);
}

function withPending(state: RawAppState, pending: PendingAnswer[]) {
  const applied = new Set(state.appliedIds?.split(","));
  const answers = pending
    .filter((p) => !applied.has(p.id) && p.at > (state.progressResetAt ?? 0))
    .sort((x, y) => x.at - y.at);
  let cards: CardsMap = parseCardsJson(state.cardsJson ?? "{}");
  const mistakes = decodeMistakes(state.mistakesLog ?? "");
  const now = Date.now();
  const today = computeLocalDay(now, new Date().getTimezoneOffset());
  const isSameDay = state.todayDay === today;
  const streakStillAlive = state.lastStudyDay === today || isConsecutiveDay(state.lastStudyDay, today);
  let todayReviews = isSameDay ? state.todayReviews : 0;
  let todayNew = isSameDay ? state.todayNew : 0;
  for (const a of answers) {
    if (a.outcome === "reset") {
      delete cards[a.code];
      continue;
    }
    if (a.outcome === "mistake" || a.outcome === "wrong") {
      mistakes.push({ flagCode: a.code, answerCode: a.answerCode ?? "", atMs: a.at });
    }
    if (a.outcome === "mistake") continue;
    const previous = cards[a.code];
    if (!previous || previous.t < a.at) cards = applyStudyAnswer(cards, a.code, a.outcome, a.at, a.answerCode);
    if (computeLocalDay(a.at, a.tz) === computeLocalDay(now, a.tz)) {
      if (a.outcome !== "introduced") todayReviews++;
      if (cardPhase(previous) === "nova") todayNew++;
    }
  }
  return {
    ...state,
    cards,
    streakDays: streakStillAlive ? state.streakDays : 0,
    todayReviews,
    todayNew,
    ...summarizeConfusions(recentMistakes(mistakes))
  };
}
