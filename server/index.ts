import {
  boolean,
  capsule,
  endpoint,
  json,
  mutation,
  type ServerContext,
  number,
  query,
  string,
  table,
  userId
} from "lakebed/server";
import { FLAG_BY_CODE, STAGES, TOTAL_FLAGS } from "../shared/catalog";
import { summarizeConfusions } from "../shared/mistakes";
import { decodeMistakes, encodeMistakes, recentMistakes, LEGACY_CLEANUP_BATCH, MISTAKES_KEPT, type MistakeEntry } from "../shared/mistake-log";
import {
  applyReview,
  applyStudyAnswer,
  cardPhase,
  computeLocalDay,
  countPhases,
  DEFAULT_SETTINGS,
  isConsecutiveDay,
  mergeCardsMaps,
  parseCardsJson,
  serializeCardsJson,
  type CardsMap,
  type ReviewOutcome
} from "../shared/srs";

function clampInt(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function isOutcome(val: string): val is ReviewOutcome {
  return val === "correct" || val === "mc_correct" || val === "wrong" || val === "known";
}

/** Formato mínimo das tabelas usadas por applyAnswers (o ctx de endpoint não carrega o schema). */
interface ProfileRow {
  id: string;
  cardsJson: string;
  appliedIds?: string;
  mistakesLog?: string;
  mistakesMigrated?: boolean;
  legacyMistakesRemaining?: boolean;
  progressResetAt?: number;
  streakDays: number;
  lastStudyDay: string;
  todayDay: string;
  todayReviews: number;
  todayNew: number;
  totalReviews: number;
  totalCorrect: number;
}
interface AppDb {
  profiles: {
    withIndex(
      name: "by_owner",
      range: (q: { eq(field: "ownerId", value: string): unknown }) => unknown
    ): { first(): Promise<ProfileRow | null> };
    update(id: string, patch: Record<string, unknown>): Promise<unknown>;
    insert(row: Record<string, unknown>): Promise<unknown>;
  };
  mistakes: {
    withIndex(
      name: "by_owner" | "by_owner_time",
      range: (q: { eq(field: "ownerId", value: string): unknown }) => unknown
    ): MistakeScan;
    delete(id: string): Promise<unknown>;
  };
}

interface MistakeScan {
  order(direction: "desc"): MistakeScan;
  take(n: number): Promise<(MistakeEntry & { id: string })[]>;
}

async function readMistakes(db: Pick<AppDb, "mistakes">, ownerId: string, profile: Pick<ProfileRow, "mistakesLog" | "mistakesMigrated"> | null) {
  const saved = decodeMistakes(profile?.mistakesLog ?? "");
  if (profile?.mistakesMigrated) return saved;
  const legacy = await db.mistakes
    .withIndex("by_owner_time", (q) => q.eq("ownerId", ownerId))
    .order("desc")
    .take(MISTAKES_KEPT);
  return recentMistakes([...saved, ...legacy]);
}

/** Uma resposta guardada no navegador e enviada em lote. "mistake" é palpite errado sem penalidade. */
interface AnswerInput {
  id: string;
  code: string;
  outcome: string;
  at: number;
  tz?: number;
  answer?: string;
  answerCode?: string;
  kind?: string;
}

/** Id curto e aleatório (8 caracteres) para respostas criadas no servidor. */
function shortId(): string {
  return Math.random().toString(36).slice(2, 10).padEnd(8, "0");
}

const MAX_BATCH = 100;
/** Janela de ids lembrados para ignorar reenvios: bem maior que um lote. */
const APPLIED_IDS_KEPT = 512;

/**
 * Aplica um lote de respostas ao perfil numa única gravação. Idempotente (ids já aplicados são
 * ignorados) e tolerante a ordem: cada resposta usa a hora em que foi dada, e uma resposta mais
 * antiga do que a última revisão já gravada daquela bandeira (vinda de outro aparelho) conta nas
 * estatísticas mas não sobrescreve o cartão.
 */
async function applyAnswers(
  ctx: ServerContext,
  identity: { userId: string; isSignedIn: boolean; displayName: string },
  rawAnswers: AnswerInput[]
): Promise<string[]> {
  const db = ctx.db as unknown as AppDb;
  const now = Date.now();
  const existing = await db.profiles.withIndex("by_owner", (q) => q.eq("ownerId", identity.userId)).first();
  const applied = new Set((existing?.appliedIds ?? "").split(",").filter(Boolean));
  const answers = rawAnswers
    .filter((a) => typeof a?.id === "string" && /^[a-zA-Z0-9_-]{1,40}$/.test(a.id) && typeof a.code === "string")
    .map((a) => ({ ...a, code: a.code.trim().toLowerCase(), at: typeof a.at === "number" && Number.isFinite(a.at) ? Math.min(Math.round(a.at), now) : now }))
    .filter((a) => FLAG_BY_CODE.has(a.code) && (a.outcome === "mistake" || a.outcome === "introduced" || isOutcome(a.outcome)))
    .sort((a, b) => a.at - b.at);

  let cards: CardsMap = existing ? parseCardsJson(existing.cardsJson) : {};
  let p = {
    streakDays: existing?.streakDays ?? 0,
    lastStudyDay: existing?.lastStudyDay ?? "",
    todayDay: existing?.todayDay ?? "",
    todayReviews: existing?.todayReviews ?? 0,
    todayNew: existing?.todayNew ?? 0,
    totalReviews: existing?.totalReviews ?? 0,
    totalCorrect: existing?.totalCorrect ?? 0
  };
  const newIds: string[] = [];
  const newMistakes: MistakeEntry[] = [];
  let reviewed = 0;

  for (const a of answers) {
    if (applied.has(a.id) || a.at <= (existing?.progressResetAt ?? 0)) continue;
    applied.add(a.id);
    newIds.push(a.id);

    const answerCode = typeof a.answerCode === "string" ? a.answerCode.trim().toLowerCase() : "";
    if (a.outcome === "mistake" || a.outcome === "wrong") {
      newMistakes.push({ flagCode: a.code, answerCode, atMs: a.at });
    }
    if (a.outcome === "mistake") continue;

    const outcome = a.outcome as ReviewOutcome;
    const day = computeLocalDay(a.at, typeof a.tz === "number" ? clampInt(a.tz, -840, 840) : 180);
    const prev = cards[a.code];
    const wasNew = cardPhase(prev) === "nova";
    if (!prev || prev.t < a.at) cards = applyStudyAnswer(cards, a.code, outcome, a.at, answerCode || undefined);
    reviewed++;

    if (outcome === "introduced") {
      if (wasNew && day >= p.todayDay) {
        if (day > p.todayDay) p.todayReviews = p.todayNew = 0;
        p.todayNew++;
        p.todayDay = day;
      }
      continue;
    }

    if (day >= p.todayDay) {
      const sameDay = day === p.todayDay;
      p.todayReviews = (sameDay ? p.todayReviews : 0) + 1;
      p.todayNew = (sameDay ? p.todayNew : 0) + (wasNew ? 1 : 0);
      p.todayDay = day;
    }
    if (!p.lastStudyDay) p.streakDays = 1;
    else if (day === p.lastStudyDay) p.streakDays = Math.max(1, p.streakDays);
    else if (day > p.lastStudyDay) p.streakDays = isConsecutiveDay(p.lastStudyDay, day) ? p.streakDays + 1 : 1;
    if (day > p.lastStudyDay) p.lastStudyDay = day;
    p.totalReviews += 1;
    p.totalCorrect += outcome === "wrong" ? 0 : 1;
  }

  if (newIds.length === 0) return answers.map((a) => a.id);

  const mistakesLog = existing?.mistakesMigrated && newMistakes.length === 0
    ? existing.mistakesLog ?? ""
    : encodeMistakes([...newMistakes.reverse(), ...await readMistakes(db, identity.userId, existing)]);
  let legacyMistakesRemaining = false;
  if (!existing?.mistakesMigrated || existing.legacyMistakesRemaining) {
    const legacy = await db.mistakes.withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
      .take(LEGACY_CLEANUP_BATCH + 1);
    for (const row of legacy.slice(0, LEGACY_CLEANUP_BATCH)) await db.mistakes.delete(row.id);
    legacyMistakesRemaining = legacy.length > LEGACY_CLEANUP_BATCH;
  }

  const stats = countPhases(cards, now);
  const payload = {
    ...p,
    displayName: labelFromAuth(identity),
    learnedCount: stats.learned,
    masteredCount: stats.dominada,
    cardsJson: reviewed > 0 || !existing ? serializeCardsJson(cards) : existing.cardsJson,
    appliedIds: [...applied].slice(-APPLIED_IDS_KEPT).join(","),
    mistakesLog,
    mistakesMigrated: true,
    legacyMistakesRemaining,
    updatedAtMs: now
  };
  if (existing) {
    await db.profiles.update(existing.id, payload);
  } else {
    await db.profiles.insert({
      ownerId: identity.userId,
      dailyGoal: DEFAULT_SETTINGS.dailyGoal,
      newPerSession: DEFAULT_SETTINGS.newPerSession,
      preferTyping: DEFAULT_SETTINGS.preferTyping,
      ...payload
    });
  }
  return answers.map((a) => a.id);
}

function labelFromAuth(auth: { isSignedIn: boolean; displayName: string }): string {
  if (auth.isSignedIn && auth.displayName.trim()) {
    return auth.displayName.trim().slice(0, 40);
  }
  return "Visitante";
}

export default capsule({
  name: "Bandeiras — Aprenda as 193 da ONU",
  favicon: "favicon.svg",
  auth: {
    requireSignIn: false,
    onGuestUpgrade: async (ctx, { guestUserId, userId: accountUserId }) => {
      const [guestProfile, accountProfile] = await Promise.all([
        ctx.db.profiles.withIndex("by_owner", (q) => q.eq("ownerId", guestUserId)).first(),
        ctx.db.profiles.withIndex("by_owner", (q) => q.eq("ownerId", accountUserId)).first()
      ]);

      if (guestProfile && accountProfile) {
        const db = ctx.db as unknown as AppDb;
        const [guestErrors, accountErrors] = await Promise.all([
          readMistakes(db, guestUserId, guestProfile),
          readMistakes(db, accountUserId, accountProfile)
        ]);
        const todayDay = [guestProfile.todayDay, accountProfile.todayDay].sort().at(-1)!;
        const todayProfiles = [guestProfile, accountProfile].filter((p) => p.todayDay === todayDay);
        const ids = new Set(`${accountProfile.appliedIds ?? ""},${guestProfile.appliedIds ?? ""}`.split(",").filter(Boolean));
        const mergedCards = mergeCardsMaps(
          parseCardsJson(accountProfile.cardsJson),
          parseCardsJson(guestProfile.cardsJson)
        );
        const now = Date.now();
        const stats = countPhases(mergedCards, now);
        const lastStudyDay =
          guestProfile.lastStudyDay > accountProfile.lastStudyDay
            ? guestProfile.lastStudyDay
            : accountProfile.lastStudyDay;

        await ctx.db.profiles.update(accountProfile.id, {
          cardsJson: serializeCardsJson(mergedCards),
          learnedCount: stats.learned,
          masteredCount: stats.dominada,
          totalReviews: accountProfile.totalReviews + guestProfile.totalReviews,
          totalCorrect: accountProfile.totalCorrect + guestProfile.totalCorrect,
          streakDays: Math.max(accountProfile.streakDays, guestProfile.streakDays),
          lastStudyDay,
          todayDay,
          todayReviews: todayProfiles.reduce((total, row) => total + row.todayReviews, 0),
          todayNew: todayProfiles.reduce((total, row) => total + row.todayNew, 0),
          appliedIds: [...ids].slice(-APPLIED_IDS_KEPT).join(","),
          mistakesLog: encodeMistakes([...accountErrors, ...guestErrors]),
          mistakesMigrated: true,
          legacyMistakesRemaining: true,
          updatedAtMs: now
        });
        await ctx.db.profiles.delete(guestProfile.id);
      }
      // Se só o convidado tiver perfil, a transferência automática de userId() move a linha para a conta.
    }
  },

  schema: {
    profiles: table({
      ownerId: userId(),
      displayName: string().default("Visitante"),
      dailyGoal: number().default(DEFAULT_SETTINGS.dailyGoal),
      newPerSession: number().default(DEFAULT_SETTINGS.newPerSession),
      preferTyping: boolean().default(DEFAULT_SETTINGS.preferTyping),
      streakDays: number().default(0),
      lastStudyDay: string().default(""),
      todayDay: string().default(""),
      todayReviews: number().default(0),
      todayNew: number().default(0),
      totalReviews: number().default(0),
      totalCorrect: number().default(0),
      learnedCount: number().default(0),
      masteredCount: number().default(0),
      cardsJson: string().default("{}"),
      // Ids das últimas respostas aplicadas: um lote reenviado (rede caiu, aba fechou) não conta duas vezes
      appliedIds: string().default(""),
      // Últimos 200 erros em uma string; a tabela antiga é limpa em lotes.
      mistakesLog: string().default(""),
      mistakesMigrated: boolean().default(false),
      legacyMistakesRemaining: boolean().default(false),
      progressResetAt: number().default(0),
      updatedAtMs: number()
    }).index("by_owner", ["ownerId"]),

    sessions: table({
      ownerId: userId(),
      day: string(),
      reviewed: number(),
      correct: number(),
      newLearned: number(),
      completedAt: number()
    }).index("by_owner", ["ownerId"]),

    // Cada erro de resposta, para descobrir as confusões mais comuns e melhorar o feedback
    mistakes: table({
      ownerId: userId(),
      flagCode: string(),
      answer: string().default(""),
      answerCode: string().default(""),
      kind: string(),
      atMs: number()
    })
      .index("by_owner", ["ownerId"])
      .index("by_flag", ["flagCode"])
      .index("by_owner_time", ["ownerId", "atMs"])
  },

  queries: {
    getState: query(
      async (ctx) => {
        const identity = ctx.auth.requireIdentity();
        // Só o perfil: esta consulta roda de novo a cada resposta, então fica o mais leve possível
        const profile = await ctx.db.profiles
          .withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
          .first();

        const now = Date.now();
        const today = computeLocalDay(now);
        const mistakesLog = profile?.mistakesMigrated
          ? profile.mistakesLog
          : encodeMistakes(await readMistakes(ctx.db as unknown as AppDb, identity.userId, profile));

        if (!profile) {
          return {
            hasProfile: false,
            displayName: labelFromAuth(identity),
            settings: { ...DEFAULT_SETTINGS },
            streakDays: 0,
            lastStudyDay: "",
            todayReviews: 0,
            todayNew: 0,
            totalReviews: 0,
            totalCorrect: 0,
            cards: {} as CardsMap,
            appliedIds: "",
            progressResetAt: 0,
            mistakesLog
          };
        }

        const cards = parseCardsJson(profile.cardsJson);
        const isSameDay = profile.todayDay === today;
        const streakStillAlive =
          profile.lastStudyDay === today || isConsecutiveDay(profile.lastStudyDay, today);

        return {
          hasProfile: true,
          displayName: profile.displayName || labelFromAuth(identity),
          settings: {
            dailyGoal: profile.dailyGoal,
            newPerSession: profile.newPerSession,
            preferTyping: profile.preferTyping
          },
          streakDays: streakStillAlive ? profile.streakDays : 0,
          lastStudyDay: profile.lastStudyDay,
          todayReviews: isSameDay ? profile.todayReviews : 0,
          todayNew: isSameDay ? profile.todayNew : 0,
          totalReviews: profile.totalReviews,
          totalCorrect: profile.totalCorrect,
          appliedIds: profile.appliedIds,
          progressResetAt: profile.progressResetAt,
          mistakesLog,
          cards
        };
      },
      {
        tool: {
          description:
            "Read the signed-in or guest learner's flag spaced-repetition progress, settings, and streak."
        }
      }
    ),

    getConfusions: query(
      async (ctx) => {
        const identity = ctx.auth.requireIdentity();
        const profile = await ctx.db.profiles.withIndex("by_owner", (q) => q.eq("ownerId", identity.userId)).first();
        const mistakes = await readMistakes(ctx.db as unknown as AppDb, identity.userId, profile);
        return summarizeConfusions(mistakes).confusions;
      },
      {
        tool: {
          description:
            "For each flag, list the other flags this learner has confused it with, most frequent first."
        }
      }
    ),

    getSummary: query(
      async (ctx) => {
        const identity = ctx.auth.requireIdentity();
        const profile = await ctx.db.profiles
          .withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
          .first();
        const now = Date.now();
        const cards = profile ? parseCardsJson(profile.cardsJson) : {};
        const stats = countPhases(cards, now);

        const stageBreakdown = STAGES.map((stage) => {
          let learned = 0;
          let mastered = 0;
          for (const c of stage.codigos) {
            const ph = cardPhase(cards[c]);
            if (ph !== "nova") learned++;
            if (ph === "dominada") mastered++;
          }
          return {
            stageId: stage.id,
            nome: stage.nome,
            total: stage.codigos.length,
            learned,
            mastered
          };
        });

        return {
          totalFlags: TOTAL_FLAGS,
          ...stats,
          streakDays: profile?.streakDays ?? 0,
          stages: stageBreakdown
        };
      },
      {
        tool: {
          description:
            "Get a compact summary of the learner's progress across all 193 UN flags and the 6 learning stages."
        }
      }
    )
  },

  mutations: {
    recordReview: mutation(
      async (
        ctx,
        args: {
          code: string;
          outcome: string;
          tzOffsetMin?: number;
          answer?: string;
          answerCode?: string;
          kind?: string;
        }
      ) => {
        const identity = ctx.auth.requireIdentity();
        const code = args.code.trim().toLowerCase();
        if (!FLAG_BY_CODE.has(code)) throw new Error("Código de bandeira inválido.");
        if (!isOutcome(args.outcome)) throw new Error("Resultado de revisão inválido.");
        // Uma resposta avulsa (Atlas, agentes): mesmo caminho do lote
        await applyAnswers(ctx as unknown as ServerContext, identity, [
          {
            id: shortId(),
            code,
            outcome: args.outcome,
            at: Date.now(),
            tz: args.tzOffsetMin,
            answer: args.answer,
            answerCode: args.answerCode,
            kind: args.kind
          }
        ]);
        return { ok: true };
      },
      {
        tool: {
          description:
            "Record a single flag study answer or mark a flag as already known (outcome: correct, mc_correct, wrong, or known).",
          args: {
            code: string(),
            outcome: string(),
            tzOffsetMin: number().optional(),
            answer: string().optional(),
            answerCode: string().optional(),
            kind: string().optional()
          }
        }
      }
    ),

    // Palpite errado numa bandeira nova: não penaliza, mas entra no registro de confusões
    logMistake: mutation(
      async (ctx, args: { code: string; answer?: string; answerCode?: string; kind?: string }) => {
        const identity = ctx.auth.requireIdentity();
        const code = args.code.trim().toLowerCase();
        if (!FLAG_BY_CODE.has(code)) throw new Error("Código de bandeira inválido.");
        await applyAnswers(ctx as unknown as ServerContext, identity, [
          {
            id: shortId(),
            code,
            outcome: "mistake",
            at: Date.now(),
            answer: args.answer,
            answerCode: args.answerCode,
            kind: args.kind
          }
        ]);
        return { ok: true };
      },
      {
        tool: {
          description: "Log a wrong guess on a flag without changing study progress.",
          args: {
            code: string(),
            answer: string().optional(),
            answerCode: string().optional(),
            kind: string().optional()
          }
        }
      }
    ),

    markBatchKnown: mutation(
      async (ctx, args: { codes: string[]; tzOffsetMin?: number }) => {
        const identity = ctx.auth.requireIdentity();
        const validCodes = [...new Set(args.codes.map((c) => c.trim().toLowerCase()))].filter((c) =>
          FLAG_BY_CODE.has(c)
        );
        if (validCodes.length === 0) return { marked: 0 };

        const now = Date.now();
        const today = computeLocalDay(now, args.tzOffsetMin ?? 180);
        const existing = await ctx.db.profiles
          .withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
          .first();

        const cards: CardsMap = existing ? parseCardsJson(existing.cardsJson) : {};
        let marked = 0;
        for (const code of validCodes) {
          cards[code] = applyReview(cards[code], "known", now);
          marked++;
        }

        const stats = countPhases(cards, now);
        const payload = {
          displayName: labelFromAuth(identity),
          learnedCount: stats.learned,
          masteredCount: stats.dominada,
          cardsJson: serializeCardsJson(cards),
          lastStudyDay: existing?.lastStudyDay || today,
          todayDay: existing?.todayDay || today,
          streakDays: Math.max(1, existing?.streakDays ?? 0),
          updatedAtMs: now
        };

        if (existing) {
          await ctx.db.profiles.update(existing.id, payload);
        } else {
          await ctx.db.profiles.insert({
            ownerId: identity.userId,
            dailyGoal: DEFAULT_SETTINGS.dailyGoal,
            newPerSession: DEFAULT_SETTINGS.newPerSession,
            preferTyping: DEFAULT_SETTINGS.preferTyping,
            todayReviews: 0,
            todayNew: marked,
            totalReviews: 0,
            totalCorrect: 0,
            ...payload
          });
        }

        return { marked };
      }
    ),

    resetCard: mutation(
      async (ctx, args: { code: string }) => {
        const identity = ctx.auth.requireIdentity();
        const code = args.code.trim().toLowerCase();
        if (!FLAG_BY_CODE.has(code)) throw new Error("Bandeira inválida.");

        const existing = await ctx.db.profiles
          .withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
          .first();
        if (!existing) return { ok: true };

        const cards = parseCardsJson(existing.cardsJson);
        delete cards[code];
        const now = Date.now();
        const stats = countPhases(cards, now);
        await ctx.db.profiles.update(existing.id, {
          cardsJson: serializeCardsJson(cards),
          learnedCount: stats.learned,
          masteredCount: stats.dominada,
          updatedAtMs: now
        });
        return { ok: true };
      },
      {
        tool: {
          description: "Reset spaced-repetition progress for a single flag back to unseen.",
          args: { code: string() }
        }
      }
    ),

    finishSession: mutation(
      async (
        ctx,
        args: { reviewed: number; correct: number; newLearned: number; tzOffsetMin?: number }
      ) => {
        const identity = ctx.auth.requireIdentity();
        const now = Date.now();
        const day = computeLocalDay(now, args.tzOffsetMin ?? 180);

        await ctx.db.sessions.insert({
          ownerId: identity.userId,
          day,
          reviewed: clampInt(args.reviewed, 0, 500),
          correct: clampInt(args.correct, 0, 500),
          newLearned: clampInt(args.newLearned, 0, 193),
          completedAt: now
        });

        // Mantém o histórico compacto (máximo 20 sessões recentes por pessoa)
        const all = await ctx.db.sessions
          .withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
          .order("desc")
          .collect();
        if (all.length > 20) {
          for (const old of all.slice(20)) {
            await ctx.db.sessions.delete(old.id);
          }
        }

        return { ok: true };
      }
    ),

    updateSettings: mutation(
      async (
        ctx,
        args: { dailyGoal?: number; newPerSession?: number; preferTyping?: boolean }
      ) => {
        const identity = ctx.auth.requireIdentity();
        const existing = await ctx.db.profiles
          .withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
          .first();

        const now = Date.now();
        const dailyGoal =
          args.dailyGoal !== undefined
            ? clampInt(args.dailyGoal, 5, 50)
            : existing?.dailyGoal ?? DEFAULT_SETTINGS.dailyGoal;
        const newPerSession =
          args.newPerSession !== undefined
            ? clampInt(args.newPerSession, 2, 10)
            : existing?.newPerSession ?? DEFAULT_SETTINGS.newPerSession;
        const preferTyping =
          args.preferTyping !== undefined
            ? Boolean(args.preferTyping)
            : existing?.preferTyping ?? DEFAULT_SETTINGS.preferTyping;

        if (existing) {
          await ctx.db.profiles.update(existing.id, {
            dailyGoal,
            newPerSession,
            preferTyping,
            displayName: labelFromAuth(identity),
            updatedAtMs: now
          });
        } else {
          await ctx.db.profiles.insert({
            ownerId: identity.userId,
            displayName: labelFromAuth(identity),
            dailyGoal,
            newPerSession,
            preferTyping,
            streakDays: 0,
            lastStudyDay: "",
            todayDay: "",
            todayReviews: 0,
            todayNew: 0,
            totalReviews: 0,
            totalCorrect: 0,
            learnedCount: 0,
            masteredCount: 0,
            cardsJson: "{}",
            updatedAtMs: now
          });
        }

        return { dailyGoal, newPerSession, preferTyping };
      },
      {
        tool: {
          description: "Update the learner's daily goal (5-50), new flags per session (2-10), and active typing preference.",
          args: {
            dailyGoal: number().optional(),
            newPerSession: number().optional(),
            preferTyping: boolean().optional()
          }
        }
      }
    ),

    resetAllProgress: mutation(async (ctx) => {
      const identity = ctx.auth.requireIdentity();
      const [existing, sessions] = await Promise.all([
        ctx.db.profiles
          .withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
          .first(),
        ctx.db.sessions
          .withIndex("by_owner", (q) => q.eq("ownerId", identity.userId))
          .collect()
      ]);

      const resetAt = Date.now();
      for (const s of sessions) {
        await ctx.db.sessions.delete(s.id);
      }

      if (existing) {
        await ctx.db.profiles.update(existing.id, {
          cardsJson: "{}",
          streakDays: 0,
          lastStudyDay: "",
          todayDay: "",
          todayReviews: 0,
          todayNew: 0,
          totalReviews: 0,
          totalCorrect: 0,
          learnedCount: 0,
          masteredCount: 0,
          progressResetAt: resetAt,
          updatedAtMs: resetAt
        });
      } else {
        await ctx.db.profiles.insert({ ownerId: identity.userId, progressResetAt: resetAt, updatedAtMs: resetAt });
      }

      return { ok: true, resetAt };
    })
  },

  endpoints: {
    /**
     * Recebe as respostas guardadas no navegador, em lote. Chamado por fetch (com keepalive ao
     * fechar a aba), então funciona mesmo quando a página está saindo. Devolve os ids que o
     * servidor já tem, para o navegador apagá-los da fila local.
     */
    answers: endpoint({ method: "POST", path: "/api/answers" }, async (ctx, req) => {
      if (!ctx.auth.isGuest && !ctx.auth.isSignedIn) return json({ error: "Sessão necessária" }, { status: 401 });
      const identity = ctx.auth.requireIdentity();
      let body: { ownerId?: string; answers?: AnswerInput[] };
      try {
        body = (await req.json()) as { answers?: AnswerInput[] };
      } catch {
        return json({ error: "JSON inválido" }, { status: 400 });
      }
      if (body?.ownerId !== undefined && body.ownerId !== identity.userId) {
        return json({ error: "A conta mudou" }, { status: 409 });
      }
      const answers = Array.isArray(body?.answers) ? body.answers.slice(0, MAX_BATCH) : [];
      const ids = await applyAnswers(ctx, identity, answers);
      return json({ ids });
    })
  }
});
