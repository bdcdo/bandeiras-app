import { INDISCERNIBLE_PAIRS, FLAG_CODES, VISUAL_GROUPS, isFlagCode } from "./catalog";
import {
  DESIRED_RETENTION,
  S_MIN,
  S_MAX,
  intervalAtRetention,
  nextMemory,
  retrievability,
  type Grade,
  type MemoryState
} from "./fsrs";

// Cartões, agendamento FSRS e datas: a parte de srs.ts que o servidor usa.

export const DAY_MS = 86_400_000;

/**
 * Depois de um erro, a bandeira só volta a vencer em 10 minutos. Na mesma sessão,
 * o reteste dela vem algumas perguntas depois (ver RETEST_GAP no cliente), dando
 * tempo de esquecer um pouco antes de tentar de novo.
 */
export const RELEARN_DELAY_MS = 10 * 60_000;

export interface CardState {
  /** Estabilidade FSRS em dias (S). O fuzz do vencimento não entra aqui. */
  stability: number;
  /** Dificuldade FSRS, de 1 a 10. */
  difficulty: number;
  /** Última revisão (epoch ms) */
  t: number;
  /** Próximo vencimento (epoch ms) */
  n: number;
  /** Acertos que contaram repetição */
  reps: number;
  /** Lapses: Again numa carta que já estava em revisão */
  lapses: number;
  /** Fase pedagógica. "nova" não é gravada. */
  state: Exclude<CardPhase, "nova">;
}

export type CardsMap = Record<string, CardState>;

export type CardPhase = "nova" | "aprendendo" | "revisando" | "dominada";

export type ReviewOutcome = "correct" | "mc_correct" | "wrong" | "known" | "introduced";

export interface UserSettings {
  dailyGoal: number;
  newPerSession: number;
  preferTyping: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
  dailyGoal: 12,
  newPerSession: 4,
  preferTyping: true
};

const PHASE_RANK: Record<CardState["state"], number> = { aprendendo: 1, revisando: 2, dominada: 3 };

function asPhase(value: unknown): CardState["state"] | undefined {
  if (value === "aprendendo" || value === "revisando" || value === "dominada") return value;
  if (value === 1) return "aprendendo";
  if (value === 2) return "revisando";
  if (value === 3) return "dominada";
  return undefined;
}

function parseCurrentCard(val: readonly unknown[]): CardState | undefined {
  const stability = Number(val[0]);
  const difficulty = Number(val[1]);
  const t = Number(val[2]);
  const n = Number(val[3]);
  const reps = Math.max(0, Math.floor(Number(val[4])));
  const lapses = Math.max(0, Math.floor(Number(val[5])));
  const state = asPhase(val[6]);
  if (!state || ![stability, difficulty, t, n, reps, lapses].every(Number.isFinite)) return undefined;
  if (stability < S_MIN || stability > S_MAX || difficulty < 1 || difficulty > 10) return undefined;
  return { stability, difficulty, t, n, reps, lapses, state };
}

/** Formato v2: {"v":2, código: [S, D, tMs, nMs, reps, lapses, estado]}. */
export function parseCardsJson(raw: string): CardsMap {
  if (!raw || raw === "{}") return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.v !== 2) return {};
    const out: CardsMap = {};
    for (const [code, val] of Object.entries(parsed)) {
      if (code === "v" || !isFlagCode(code) || !Array.isArray(val)) continue;
      const card = val.length === 7 ? parseCurrentCard(val) : undefined;
      if (card) out[code] = card;
    }
    return out;
  } catch {
    return {};
  }
}

export type CardTuple = [number, number, number, number, number, number, CardState["state"]];

export function cardToTuple(c: CardState): CardTuple {
  return [
    Math.round(c.stability * 1e8) / 1e8,
    Math.round(c.difficulty * 1e8) / 1e8,
    Math.round(c.t),
    Math.round(c.n),
    Math.max(0, Math.floor(c.reps)),
    Math.max(0, Math.floor(c.lapses)),
    c.state
  ];
}

export function serializeCardsJson(cards: CardsMap): string {
  const compact: Record<string, number | CardTuple> = { v: 2 };
  for (const [code, c] of Object.entries(cards)) {
    if (!isFlagCode(code) || !c || c.t <= 0) continue;
    compact[code] = cardToTuple(c);
  }
  return JSON.stringify(compact);
}

/** Probabilidade de acerto agora, pela curva do FSRS. */
export function memoryAt(card: CardState | undefined, nowMs: number): number {
  if (!card || card.t <= 0 || !(card.stability > 0)) return 0;
  const elapsedDays = Math.max(0, (nowMs - card.t) / DAY_MS);
  return retrievability(elapsedDays, card.stability);
}

export function cardPhase(card: CardState | undefined): CardPhase {
  if (!card || card.t <= 0 || !card.state) return "nova";
  return card.state;
}

export function isDue(card: CardState | undefined, nowMs: number): boolean {
  if (!card || card.t <= 0) return false;
  return card.n <= nowMs;
}

/** Menos de um dia conta como revisão do mesmo dia: o modelo recebe elapsedDays = 0. */
function modelElapsedDays(prevT: number, nowMs: number): number {
  const days = (nowMs - prevT) / DAY_MS;
  if (!Number.isFinite(days) || days < 1) return 0;
  return days;
}

const GRADE: Record<Exclude<ReviewOutcome, "introduced">, Grade> = {
  wrong: 1,
  mc_correct: 2,
  correct: 3,
  known: 4
};

function phaseAfterSuccess(stability: number, reps: number): CardState["state"] {
  if (reps >= 4 || stability >= 21) return "dominada";
  return "revisando";
}

/**
 * Fuzz pequeno no vencimento, no estilo Anki, para as bandeiras não vencerem
 * no mesmo minuto. Não altera a estabilidade.
 */
function fuzzedDueMs(nowMs: number, intervalDays: number, code: string): number {
  // FNV-1a: a mesma resposta tem o mesmo vencimento no navegador e no servidor.
  let hash = 2166136261;
  const key = `${nowMs}:${code}`;
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  }
  const jitterMs = (hash >>> 0) % (30 * 60_000);
  return nowMs + intervalDays * DAY_MS + jitterMs;
}

function scheduleSuccess(memory: MemoryState, nowMs: number, reps: number, lapses: number, code: string): CardState {
  return {
    stability: memory.stability,
    difficulty: memory.difficulty,
    t: nowMs,
    n: fuzzedDueMs(nowMs, intervalAtRetention(memory.stability, DESIRED_RETENTION), code),
    reps,
    lapses,
    state: phaseAfterSuccess(memory.stability, reps)
  };
}

function blankMemory(): MemoryState {
  return { stability: 0, difficulty: 0 };
}

export function applyReview(prev: CardState | undefined, outcome: ReviewOutcome, nowMs: number, code = ""): CardState {
  if (outcome === "introduced") {
    if (prev && prev.t > 0) return prev;
    const memory = nextMemory(blankMemory(), 0, 1);
    return {
      stability: memory.stability,
      difficulty: memory.difficulty,
      t: nowMs,
      n: nowMs + RELEARN_DELAY_MS,
      reps: 0,
      lapses: 0,
      state: "aprendendo"
    };
  }

  const grade = GRADE[outcome];
  const hasState = Boolean(prev && prev.t > 0 && prev.stability > 0 && prev.difficulty > 0);
  if (!hasState || !prev) {
    const memory = nextMemory(blankMemory(), 0, grade);
    if (outcome === "wrong") {
      return {
        stability: memory.stability,
        difficulty: memory.difficulty,
        t: nowMs,
        n: nowMs + RELEARN_DELAY_MS,
        reps: 0,
        lapses: 0,
        state: "aprendendo"
      };
    }
    const reps = outcome === "known" ? 2 : 1;
    return scheduleSuccess(memory, nowMs, reps, 0, code);
  }

  const elapsed = modelElapsedDays(prev.t, nowMs);
  const memory = nextMemory({ stability: prev.stability, difficulty: prev.difficulty }, elapsed, grade);
  if (outcome === "wrong") {
    return {
      stability: memory.stability,
      difficulty: memory.difficulty,
      t: nowMs,
      n: nowMs + RELEARN_DELAY_MS,
      reps: prev.reps,
      lapses: prev.lapses + (prev.state === "aprendendo" ? 0 : 1),
      state: "aprendendo"
    };
  }
  const reps = outcome === "known" ? Math.max(prev.reps + 1, 2) : prev.reps + 1;
  return scheduleSuccess(memory, nowMs, reps, prev.lapses, code);
}

function cardMoreAdvanced(a: CardState, b: CardState): boolean {
  const byPhase = PHASE_RANK[a.state] - PHASE_RANK[b.state];
  if (byPhase !== 0) return byPhase > 0;
  if (a.reps !== b.reps) return a.reps > b.reps;
  if (a.stability !== b.stability) return a.stability > b.stability;
  return a.t > b.t;
}

export function mergeCardsMaps(base: CardsMap, incoming: CardsMap): CardsMap {
  const merged: CardsMap = { ...base };
  for (const [code, inc] of Object.entries(incoming)) {
    const cur = merged[code];
    if (!cur) {
      merged[code] = inc;
      continue;
    }
    const winner = cardMoreAdvanced(inc, cur) ? inc : cur;
    const other = winner === inc ? cur : inc;
    // O estado mais avançado fica. Um vencimento mais cedo, ainda de pé
    // depois da última revisão desse estado, não se perde.
    if (other.n < winner.n && other.n >= winner.t) {
      merged[code] = { ...winner, n: other.n };
    } else {
      merged[code] = winner;
    }
  }
  return merged;
}

/** As duas bandeiras compartilham uma família visual curada. */
export function sharesVisualFamily(a: string, b: string): boolean {
  const left = VISUAL_GROUPS[a];
  const right = VISUAL_GROUPS[b];
  if (!left?.length || !right?.length) return false;
  const ids = new Set(right);
  return left.some((id) => ids.has(id));
}

/**
 * Grava a resposta. Se o erro nomeia outra bandeira que já tem carta e é par
 * indiscernível ou da mesma família, só antecipa o vencimento dela: a pessoa
 * não revisou essa carta, então a estabilidade e os lapses ficam.
 */
export function applyStudyAnswer(
  cards: CardsMap,
  code: string,
  outcome: ReviewOutcome,
  nowMs: number,
  answerCode?: string
): CardsMap {
  const next: CardsMap = { ...cards, [code]: applyReview(cards[code], outcome, nowMs, code) };
  if (outcome !== "wrong") return next;
  const named = answerCode?.trim().toLowerCase();
  if (!named || named === code || !isFlagCode(named)) return next;
  if (!areIndiscernible(code, named) && !sharesVisualFamily(code, named)) return next;
  const partner = next[named];
  if (!partner || partner.t <= 0 || partner.t > nowMs) return next;
  const soon = nowMs + RELEARN_DELAY_MS;
  if (partner.n <= soon) return next;
  return { ...next, [named]: { ...partner, n: soon } };
}

export function countPhases(cards: CardsMap, nowMs: number) {
  let aprendendo = 0;
  let revisando = 0;
  let dominada = 0;
  let dueCount = 0;

  for (const code of FLAG_CODES) {
    const c = cards[code];
    const phase = cardPhase(c);
    if (phase === "aprendendo") aprendendo++;
    else if (phase === "revisando") revisando++;
    else if (phase === "dominada") dominada++;
    if (isDue(c, nowMs)) dueCount++;
  }

  const learned = aprendendo + revisando + dominada;
  const novas = FLAG_CODES.length - learned;
  return { novas, aprendendo, revisando, dominada, learned, dueCount };
}

export function getIndiscerniblePartners(code: string): string[] {
  const out = new Set<string>();
  for (const [a, b] of INDISCERNIBLE_PAIRS) {
    if (a === code) out.add(b);
    if (b === code) out.add(a);
  }
  return [...out];
}

export function areIndiscernible(a: string, b: string): boolean {
  return getIndiscerniblePartners(a).includes(b);
}

export function computeLocalDay(nowMs: number, tzOffsetMin = 180): string {
  // Virada às 4h da manhã para quem estuda de madrugada contar no mesmo dia
  const shifted = new Date(nowMs - (tzOffsetMin + 240) * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isConsecutiveDay(prevDay: string, currentDay: string): boolean {
  if (!prevDay || !currentDay || prevDay === currentDay) return false;
  const a = Date.parse(`${prevDay}T12:00:00Z`);
  const b = Date.parse(`${currentDay}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const diffDays = Math.round((b - a) / DAY_MS);
  return diffDays === 1;
}
