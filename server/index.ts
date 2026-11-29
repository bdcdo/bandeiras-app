import { boolean, capsule, endpoint, json, mutation, number, query, string, table, userId } from "lakebed/server";

const DEF = { dailyGoal: 12, newPerSession: 4, preferTyping: true };
const FRIEND = "guest:_GSiYKsyWTN2-q3CKBJes71egFKcshkU";
const PHASES = new Set(["aprendendo", "revisando", "dominada"]);

type Card = [number, number, number, number, number, number, string];
type Cards = Record<string, Card>;

const clamp = (v: number, a: number, b: number) => (Number.isFinite(v) ? Math.max(a, Math.min(b, Math.round(v))) : a);
const isCode = (v: unknown): v is string => typeof v === "string" && /^[a-z]{2}$/.test(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const nextDay = (a: string, b: string) => !!a && Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`) === 86_400_000;
const nameOf = (a: { isSignedIn: boolean; displayName: string }) => (a.isSignedIn && a.displayName.trim() ? a.displayName.trim().slice(0, 40) : "Visitante");
const byOwner = (db: any, ownerId: string) => db.profiles.withIndex("by_owner", (q: any) => q.eq("ownerId", ownerId)).first();

const validCard = (v: unknown): v is Card =>
  Array.isArray(v) && v.length === 7 && PHASES.has(String(v[6])) &&
  v.slice(0, 6).every((n) => typeof n === "number" && Number.isFinite(n)) &&
  v[0] >= 0.001 && v[0] <= 36500 && v[1] >= 1 && v[1] <= 10 && v[2] > 0;

function parseCards(raw?: string): Cards {
  const out: Cards = {};
  if (!raw || raw === "{}") return out;
  try {
    const p = JSON.parse(raw);
    if (p?.v === 2) for (const [k, v] of Object.entries(p)) if (isCode(k) && validCard(v)) out[k] = v;
  } catch {}
  return out;
}

function packCards(cards: Cards) {
  let learnedCount = 0;
  let masteredCount = 0;
  const out: Record<string, unknown> = { v: 2 };
  for (const [k, v] of Object.entries(cards)) {
    out[k] = v;
    learnedCount++;
    if (v[6] === "dominada") masteredCount++;
  }
  return { cardsJson: JSON.stringify(out), learnedCount, masteredCount };
}

function mergeLogs(a = "", b = "") {
  return [...a.split("|"), ...b.split("|")]
    .filter(Boolean)
    .sort((x, y) => (parseInt(y.slice(4), 36) || 0) - (parseInt(x.slice(4), 36) || 0))
    .slice(0, 200)
    .join("|");
}

async function mergeProfiles(db: any, g: any, a: any) {
  const cards = parseCards(a.cardsJson);
  for (const [k, v] of Object.entries(parseCards(g.cardsJson))) if (!cards[k] || v[2] >= cards[k][2]) cards[k] = v;
  const todayDay = g.todayDay > a.todayDay ? g.todayDay : a.todayDay;
  const same = [g, a].filter((p) => p.todayDay === todayDay);
  const ids = new Set(`${a.appliedIds ?? ""},${g.appliedIds ?? ""}`.split(",").filter(Boolean));
  await db.profiles.update(a.id, {
    ...packCards(cards),
    totalReviews: a.totalReviews + g.totalReviews,
    totalCorrect: a.totalCorrect + g.totalCorrect,
    streakDays: Math.max(a.streakDays, g.streakDays),
    lastStudyDay: g.lastStudyDay > a.lastStudyDay ? g.lastStudyDay : a.lastStudyDay,
    todayDay,
    todayReviews: same.reduce((s, r) => s + r.todayReviews, 0),
    todayNew: same.reduce((s, r) => s + r.todayNew, 0),
    appliedIds: [...ids].slice(-512).join(","),
    mistakesLog: mergeLogs(a.mistakesLog, g.mistakesLog),
    updatedAtMs: Date.now()
  });
  await db.profiles.delete(g.id);
}

export default capsule({
  name: "Bandeiras — Aprenda as 193 da ONU",
  favicon: "favicon.svg",
  auth: {
    requireSignIn: false,
    onGuestUpgrade: async (ctx, { guestUserId, userId: uid }) => {
      const [g, a] = await Promise.all([byOwner(ctx.db, guestUserId), byOwner(ctx.db, uid)]);
      if (g && a) await mergeProfiles(ctx.db, g, a);
    }
  },

  schema: {
    profiles: table({
      ownerId: userId(),
      displayName: string().default("Visitante"),
      dailyGoal: number().default(DEF.dailyGoal),
      newPerSession: number().default(DEF.newPerSession),
      preferTyping: boolean().default(DEF.preferTyping),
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
      appliedIds: string().default(""),
      mistakesLog: string().default(""),
      progressResetAt: number().default(0),
      updatedAtMs: number()
    }).index("by_owner", ["ownerId"])
  },

  queries: {
    getState: query(async (ctx) => {
      const id = ctx.auth.requireIdentity();
      const p = await byOwner(ctx.db, id.userId);
      return {
        hasProfile: Boolean(p),
        displayName: p?.displayName || nameOf(id),
        settings: p ? { dailyGoal: p.dailyGoal, newPerSession: p.newPerSession, preferTyping: p.preferTyping } : { ...DEF },
        streakDays: p?.streakDays ?? 0,
        lastStudyDay: p?.lastStudyDay ?? "",
        todayDay: p?.todayDay ?? "",
        todayReviews: p?.todayReviews ?? 0,
        todayNew: p?.todayNew ?? 0,
        totalReviews: p?.totalReviews ?? 0,
        totalCorrect: p?.totalCorrect ?? 0,
        cardsJson: p?.cardsJson ?? "{}",
        appliedIds: p?.appliedIds ?? "",
        progressResetAt: p?.progressResetAt ?? 0,
        mistakesLog: p?.mistakesLog ?? ""
      };
    })
  },

  mutations: {
    updateSettings: mutation(async (ctx, args: { dailyGoal?: number; newPerSession?: number; preferTyping?: boolean }) => {
      const id = ctx.auth.requireIdentity();
      const p = await byOwner(ctx.db, id.userId);
      const patch = {
        dailyGoal: args.dailyGoal !== undefined ? clamp(args.dailyGoal, 5, 50) : p?.dailyGoal ?? DEF.dailyGoal,
        newPerSession: args.newPerSession !== undefined ? clamp(args.newPerSession, 2, 10) : p?.newPerSession ?? DEF.newPerSession,
        preferTyping: args.preferTyping !== undefined ? Boolean(args.preferTyping) : p?.preferTyping ?? DEF.preferTyping
      };
      const row = { ...patch, displayName: nameOf(id), updatedAtMs: Date.now() };
      if (p) await ctx.db.profiles.update(p.id, row);
      else await ctx.db.profiles.insert({ ownerId: id.userId, ...row });
      return patch;
    }),

    resetAllProgress: mutation(async (ctx) => {
      const id = ctx.auth.requireIdentity();
      const p = await byOwner(ctx.db, id.userId);
      const resetAt = Date.now();
      const patch = {
        cardsJson: "{}", streakDays: 0, lastStudyDay: "", todayDay: "",
        todayReviews: 0, todayNew: 0, totalReviews: 0, totalCorrect: 0,
        learnedCount: 0, masteredCount: 0, mistakesLog: "",
        progressResetAt: resetAt, updatedAtMs: resetAt
      };
      if (p) await ctx.db.profiles.update(p.id, patch);
      else await ctx.db.profiles.insert({ ownerId: id.userId, progressResetAt: resetAt, updatedAtMs: resetAt });
      return { ok: true, resetAt };
    }),

    claimFriendGuest: mutation(async (ctx) => {
      const id = ctx.auth.requireSignedIn();
      if (!/\b(joao|gabriel)\b/.test(id.displayName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase())) return { claimed: false };
      const g = await byOwner(ctx.db, FRIEND);
      if (!g) return { claimed: false };
      const a = await byOwner(ctx.db, id.userId);
      if (a) await mergeProfiles(ctx.db, g, a);
      else await ctx.db.profiles.update(g.id, { ownerId: id.userId, displayName: nameOf(id), updatedAtMs: Date.now() });
      return { claimed: true };
    })
  },

  endpoints: {
    answers: endpoint({ method: "POST", path: "/api/answers" }, async (ctx, req) => {
      if (!ctx.auth.isGuest && !ctx.auth.isSignedIn) return json({ error: "Sessão necessária" }, { status: 401 });
      const id = ctx.auth.requireIdentity();
      let b: any;
      try { b = await req.json(); } catch { return json({ error: "JSON inválido" }, { status: 400 }); }
      if (b?.ownerId !== undefined && b.ownerId !== id.userId) return json({ error: "A conta mudou" }, { status: 409 });

      const ids = (Array.isArray(b?.ids) ? b.ids.slice(0, 100) : []).filter((x: unknown): x is string => typeof x === "string" && /^[a-zA-Z0-9_-]{1,40}$/.test(x));
      if (!ids.length) return json({ ids: [] });
      const now = Date.now();
      const p = await byOwner(ctx.db, id.userId);
      const applied = new Set((p?.appliedIds ?? "").split(",").filter(Boolean));
      const fresh = ids.filter((x: string) => !applied.has(x));
      if (!fresh.length || (typeof b.maxAt === "number" && b.maxAt <= (p?.progressResetAt ?? 0))) return json({ ids });
      for (const x of fresh) applied.add(x);

      const cards = parseCards(p?.cardsJson);
      let addedNew = 0;
      if (b.cards && typeof b.cards === "object") {
        for (const [k, v] of Object.entries(b.cards)) {
          if (!isCode(k)) continue;
          if (v === null) { delete cards[k]; continue; }
          if (validCard(v) && (!cards[k] || cards[k][2] <= v[2])) {
            if (!cards[k]) addedNew++;
            cards[k] = v;
          }
        }
      }

      const rev = clamp(Number(b.reviews ?? 0), 0, 100);
      const cor = clamp(Number(b.correct ?? 0), 0, rev);
      const day = isDay(b.day) ? b.day : "";
      let todayDay = p?.todayDay ?? "";
      let todayReviews = p?.todayReviews ?? 0;
      let todayNew = p?.todayNew ?? 0;
      let streakDays = p?.streakDays ?? 0;
      let lastStudyDay = p?.lastStudyDay ?? "";

      if (day && day >= todayDay) {
        if (day > todayDay) todayReviews = todayNew = 0;
        todayDay = day;
        todayReviews += rev;
        todayNew += addedNew;
      }
      if (day && rev > 0) {
        if (!lastStudyDay) streakDays = 1;
        else if (day === lastStudyDay) streakDays = Math.max(1, streakDays);
        else if (day > lastStudyDay) streakDays = nextDay(lastStudyDay, day) ? streakDays + 1 : 1;
        if (day > lastStudyDay) lastStudyDay = day;
      }

      const errs = typeof b.mistakes === "string" ? b.mistakes : "";
      const patch = {
        ...packCards(cards),
        displayName: nameOf(id),
        todayDay, todayReviews, todayNew, streakDays, lastStudyDay,
        totalReviews: (p?.totalReviews ?? 0) + rev,
        totalCorrect: (p?.totalCorrect ?? 0) + cor,
        appliedIds: [...applied].slice(-512).join(","),
        mistakesLog: errs ? mergeLogs(errs, p?.mistakesLog) : p?.mistakesLog ?? "",
        updatedAtMs: now
      };
      if (p) await (ctx.db as any).profiles.update(p.id, patch);
      else await (ctx.db as any).profiles.insert({ ownerId: id.userId, ...DEF, ...patch });
      return json({ ids });
    })
  }
});
