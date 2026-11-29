import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "lakebed/server") {
      return nextResolve(
        "data:text/javascript," +
          encodeURIComponent(`
            const field = () => ({ default: () => field(), optional: () => field() });
            export const string = field, number = field, boolean = field, userId = field;
            export const table = (cols) => ({ cols, index: () => ({ cols }) });
            export const query = (fn) => fn;
            export const mutation = (fn) => fn;
            export const endpoint = (meta, fn) => ({ meta, handler: fn });
            export const json = (body, init = {}) => ({ status: init.status ?? 200, body });
            export const capsule = (def) => def;
          `),
        context
      );
    }
    return nextResolve(specifier, context);
  }
});

const { default: app } = await import("../server/index.ts");

function makeDb() {
  const rows = new Map();
  let seq = 1;
  const profiles = {
    withIndex(_name, rangeFn) {
      let target;
      rangeFn({ eq(_f, val) { target = val; } });
      return {
        async first() {
          for (const row of rows.values()) if (row.ownerId === target) return { ...row };
          return null;
        }
      };
    },
    async insert(row) {
      const id = `p_${seq++}`;
      rows.set(id, {
        id,
        displayName: "Visitante",
        dailyGoal: 12,
        newPerSession: 4,
        preferTyping: true,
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
        appliedIds: "",
        mistakesLog: "",
        progressResetAt: 0,
        updatedAtMs: 0,
        ...row
      });
      return id;
    },
    async update(id, patch) {
      const cur = rows.get(id);
      assert.ok(cur, `update on missing id ${id}`);
      rows.set(id, { ...cur, ...patch });
    },
    async delete(id) {
      rows.delete(id);
    }
  };
  return { db: { profiles }, rows };
}

function makeCtx(db, identity) {
  return {
    db,
    auth: {
      isGuest: Boolean(identity && !identity.isSignedIn),
      isSignedIn: Boolean(identity?.isSignedIn),
      requireIdentity() {
        if (!identity) throw new Error("Unauthenticated");
        return identity;
      },
      requireSignedIn() {
        if (!identity?.isSignedIn) throw new Error("Sign in required");
        return identity;
      }
    }
  };
}

const reqOf = (body) => ({ json: async () => body });
const guest = { userId: "guest:1", isSignedIn: false, displayName: "" };
const card = (t, state = "revisando") => [5, 5, t, t + 86_400_000, 1, 0, state];

test("getState retorna padrões para perfil novo e reflete lote agregado em /api/answers", async () => {
  const { db } = makeDb();
  const ctx = makeCtx(db, guest);

  const empty = await app.queries.getState(ctx);
  assert.equal(empty.hasProfile, false);
  assert.equal(empty.cardsJson, "{}");
  assert.equal(empty.settings.dailyGoal, 12);

  const t1 = Date.now() - 5000;
  const t2 = Date.now() - 4000;
  const res = await app.endpoints.answers.handler(ctx, reqOf({
    ownerId: guest.userId,
    ids: ["a1", "a2"],
    cards: { br: card(t1, "dominada"), jp: card(t2, "aprendendo") },
    mistakes: `jpbd${Math.round(t2).toString(36)}`,
    day: "2026-11-28",
    reviews: 2,
    correct: 1,
    maxAt: t2
  }));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ids, ["a1", "a2"]);

  // Reenvio dos mesmos IDs é idempotente
  await app.endpoints.answers.handler(ctx, reqOf({
    ownerId: guest.userId,
    ids: ["a1"],
    cards: { br: card(t1, "dominada") },
    day: "2026-11-28",
    reviews: 1,
    correct: 1,
    maxAt: t1
  }));

  const state = await app.queries.getState(ctx);
  assert.equal(state.hasProfile, true);
  assert.equal(state.totalReviews, 2);
  assert.equal(state.totalCorrect, 1);
  assert.equal(state.todayReviews, 2);
  assert.equal(state.todayNew, 2);
  assert.equal(state.streakDays, 1);
  assert.ok(state.mistakesLog.startsWith("jpbd"));
  const parsed = JSON.parse(state.cardsJson);
  assert.equal(parsed.br[6], "dominada");
  assert.equal(parsed.jp[6], "aprendendo");
});

test("/api/answers rejeita sessão ausente (401), conta trocada (409) e preserva streak entre dias", async () => {
  const { db } = makeDb();
  const anon = makeCtx(db, null);
  assert.equal((await app.endpoints.answers.handler(anon, reqOf({ ids: [] }))).status, 401);

  const ctx = makeCtx(db, guest);
  assert.equal((await app.endpoints.answers.handler(ctx, reqOf({ ownerId: "other", ids: [] }))).status, 409);

  const t1 = Date.now() - 2 * 86_400_000;
  const t2 = Date.now() - 86_400_000;
  const t3 = Date.now() - 1000;
  await app.endpoints.answers.handler(ctx, reqOf({
    ownerId: guest.userId, ids: ["d1"], cards: { br: card(t1) }, day: "2026-11-26", reviews: 1, correct: 1, maxAt: t1
  }));
  await app.endpoints.answers.handler(ctx, reqOf({
    ownerId: guest.userId, ids: ["d2"], cards: { ar: card(t2) }, day: "2026-11-27", reviews: 1, correct: 1, maxAt: t2
  }));
  assert.equal((await app.queries.getState(ctx)).streakDays, 2);

  // Pulo de 2 dias zera a sequência para 1
  await app.endpoints.answers.handler(ctx, reqOf({
    ownerId: guest.userId, ids: ["d3"], cards: { fr: card(t3) }, day: "2026-11-29", reviews: 1, correct: 1, maxAt: t3
  }));
  assert.equal((await app.queries.getState(ctx)).streakDays, 1);
});

test("updateSettings, reset de bandeira via /api/answers e resetAllProgress funcionam corretamente", async () => {
  const { db } = makeDb();
  const ctx = makeCtx(db, guest);
  const s = await app.mutations.updateSettings(ctx, { dailyGoal: 99, newPerSession: 1, preferTyping: false });
  assert.deepEqual(s, { dailyGoal: 50, newPerSession: 2, preferTyping: false });

  const t = Date.now() - 1000;
  await app.endpoints.answers.handler(ctx, reqOf({
    ownerId: guest.userId,
    ids: ["r1", "r2"],
    cards: { br: card(t), jp: card(t + 1) },
    day: "2026-11-29",
    reviews: 2,
    correct: 2,
    maxAt: t + 1
  }));

  // Reset de uma única bandeira via card=null
  await app.endpoints.answers.handler(ctx, reqOf({
    ownerId: guest.userId, ids: ["r3"], cards: { br: null }, day: "2026-11-29", reviews: 0, correct: 0, maxAt: t + 2
  }));
  const afterSingle = JSON.parse((await app.queries.getState(ctx)).cardsJson);
  assert.equal(afterSingle.br, undefined);
  assert.ok(afterSingle.jp);

  const { resetAt } = await app.mutations.resetAllProgress(ctx);
  assert.ok(resetAt > 0);
  const afterAll = await app.queries.getState(ctx);
  assert.equal(afterAll.cardsJson, "{}");
  assert.equal(afterAll.totalReviews, 0);

  // Lote com maxAt anterior ao reset é ignorado
  await app.endpoints.answers.handler(ctx, reqOf({
    ownerId: guest.userId, ids: ["old"], cards: { br: card(resetAt - 10) }, day: "2026-11-29", reviews: 1, correct: 1, maxAt: resetAt - 10
  }));
  assert.equal((await app.queries.getState(ctx)).cardsJson, "{}");
});

test("onGuestUpgrade mescla perfis preservando o cartão mais recente e claimFriendGuest vincula João Gabriel", async () => {
  const { db, rows } = makeDb();
  const account = { userId: "acct:jg", isSignedIn: true, displayName: "João Gabriel" };
  const other = { userId: "acct:other", isSignedIn: true, displayName: "Maria Silva" };

  const tOld = Date.now() - 10_000;
  const tNew = Date.now() - 5_000;
  await db.profiles.insert({
    ownerId: "guest:_GSiYKsyWTN2-q3CKBJes71egFKcshkU",
    cardsJson: JSON.stringify({ v: 2, br: card(tNew, "dominada"), jp: card(tOld) }),
    totalReviews: 10,
    totalCorrect: 8,
    streakDays: 3,
    todayDay: "2026-11-29",
    todayReviews: 5,
    todayNew: 2,
    lastStudyDay: "2026-11-29"
  });

  assert.deepEqual(await app.mutations.claimFriendGuest(makeCtx(db, other)), { claimed: false });

  await db.profiles.insert({
    ownerId: account.userId,
    cardsJson: JSON.stringify({ v: 2, br: card(tOld, "aprendendo"), ar: card(tNew) }),
    totalReviews: 4,
    totalCorrect: 4,
    streakDays: 1,
    todayDay: "2026-11-29",
    todayReviews: 2,
    todayNew: 1,
    lastStudyDay: "2026-11-29"
  });

  assert.deepEqual(await app.mutations.claimFriendGuest(makeCtx(db, account)), { claimed: true });
  assert.equal(rows.size, 1);
  const merged = await app.queries.getState(makeCtx(db, account));
  assert.equal(merged.totalReviews, 14);
  assert.equal(merged.todayReviews, 7);
  assert.equal(merged.streakDays, 3);
  const cards = JSON.parse(merged.cardsJson);
  assert.equal(cards.br[6], "dominada");
  assert.ok(cards.jp && cards.ar);
});
