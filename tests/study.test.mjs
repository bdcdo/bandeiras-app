import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith(".ts") && /^\.{1,2}\//.test(specifier) && !specifier.endsWith(".ts")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  }
});

const catalog = await import("../shared/catalog.ts");
catalog.hydrateCatalog(
  JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")),
  JSON.parse(readFileSync(new URL("../data/hooks.json", import.meta.url), "utf8"))
);
const { FLAGS, FLAG_BY_CODE, STAGES } = catalog;
const { flagComparison, flagHook } = await import("../shared/hooks.ts");
const { decodeMistakes, encodeMistakes, recentMistakes } = await import("../shared/mistake-log.ts");
const { summarizeConfusions } = await import("../shared/mistakes.ts");
const {
  DAY_MS, RELEARN_DELAY_MS, applyReview, applyStudyAnswer, areIndiscernible, buildStudyQueue, mergeCardsMaps,
  parseCardsJson, pickDistractors, prepareImageQuestion, selectNew, serializeCardsJson, spaceStudySteps
} = await import("../shared/srs.ts");
const { intervalAtRetention, nextMemory, retrievability, stability0 } = await import("../shared/fsrs.ts");

const now = Date.now();
const presented = applyReview(undefined, "introduced", now);
const allSeen = Object.fromEntries(FLAGS.map(({ c }) => [c, presented]));
const plan = { mode: "daily", newPerSession: 4, preferTyping: true, nowMs: now };
const codes = (steps) => steps.map((s) => s.code);
function noConsecutive(steps, previous) {
  for (const step of steps) {
    assert.notEqual(step.code, previous);
    previous = step.code;
  }
}

test("catálogo cobre os 193 países, com cinco continentes em cada etapa e bandeiras icônicas cedo", () => {
  assert.equal(new Set(FLAGS.map((f) => f.c)).size, 193);
  assert.deepEqual(STAGES.flatMap((stage) => stage.codigos), FLAGS.map((f) => f.c));
  for (const [i, flag] of FLAGS.entries()) {
    assert.equal(flag.o, i + 1);
    assert.ok(STAGES.find((stage) => stage.id === flag.st).codigos.includes(flag.c));
    assert.ok(flagHook(flag.c));
  }
  for (const stage of STAGES) {
    assert.equal(new Set(stage.codigos.map((code) => FLAG_BY_CODE.get(code).r)).size, 5);
  }
  for (const code of ["kr", "kp", "kh", "al", "bb", "bd", "ba"]) assert.ok(FLAG_BY_CODE.get(code).o <= 26);
});

test("a dica dos Congos aponta o fundo azul e funciona nos dois sentidos", () => {
  const pair = flagComparison("cd", "cg");
  assert.match(pair[0], /Congo Democrático.*azul/);
  assert.deepEqual(flagComparison("cg", "cd"), [pair[1], pair[0]]);
  assert.match(flagHook("sv"), /louros.*cinco vulcões/);
});

test("dicas explicam o ponto de referência e a bandeira confundida em palavras simples", () => {
  const [ivoryCoast, ireland] = flagComparison("ci", "ie");
  assert.match(ivoryCoast, /esquerda é laranja/);
  assert.match(ireland, /esquerda é verde/);
  assert.match(flagHook("gw"), /estrela preta.*lado esquerdo/);
  const [uzbekistan, kyrgyzstan] = flagComparison("uz", "kg");
  assert.match(uzbekistan, /12 estrelas.*12 meses/);
  assert.match(kyrgyzstan, /sol amarelo.*40 raios.*casa redonda parecida com uma tenda/);
});

test("a escolha por imagens dá prioridade às semelhanças visuais e aos erros pessoais", () => {
  for (let i = 0; i < 20; i++) {
    const australia = pickDistractors("au", 3, "smart", allSeen, undefined, undefined, "flag");
    assert.ok(australia.includes("nz") || australia.includes("tv"));
    assert.ok(australia.every((code) => ["nz", "tv", "gb", "fj"].includes(code)));
    const cambodia = pickDistractors("kh", 3, "smart", allSeen, undefined, ["tm"], "flag");
    assert.ok(cambodia.includes("tm") && cambodia.some((code) => ["la", "kp", "cr", "th"].includes(code)));
  }
  assert.deepEqual(pickDistractors("si", 3, "smart", allSeen, ["rs"], ["sk"], "flag"), ["rs"]);
});

test("imagens só usam bandeiras já apresentadas, inclusive ao retomar uma fila antiga", () => {
  const queued = { uid: "imagens", code: "kh", kind: "mc-flag", options: ["kh", "la", "kp", "tm"] };
  const sparse = { kh: presented, kp: presented, th: presented };
  assert.deepEqual(new Set(pickDistractors("kh", 3, "smart", sparse, undefined, ["tm"], "flag")), new Set(["kp", "th"]));
  assert.equal(prepareImageQuestion(queued, sparse).kind, "mc-name");
  const ready = prepareImageQuestion(queued, { ...sparse, cr: presented }, ["tm"]);
  assert.equal(ready.kind, "mc-flag");
  assert.deepEqual(new Set(ready.options), new Set(["kh", "kp", "th", "cr"]));
  assert.strictEqual(prepareImageQuestion(ready, { ...sparse, cr: presented }), ready);
  assert.equal(prepareImageQuestion(queued, { la: presented, kp: presented, th: presented }).kind, "mc-name");
});

test("cada enunciado tem quatro opções únicas e nunca apresenta duas bandeiras gêmeas", () => {
  for (const { c } of FLAGS) {
    for (const focus of ["flag", "name"]) {
      const options = [c, ...pickDistractors(c, 3, "smart", allSeen, undefined, ["ro", "td"], focus)];
      assert.equal(new Set(options).size, 4);
      for (const [i, a] of options.entries()) {
        for (const b of options.slice(i + 1)) assert.ok(!areIndiscernible(a, b));
      }
    }
  }
});

test("revisões vencidas e reforço sorteiam a ordem com os mesmos cartões elegíveis", (t) => {
  const due = ["br", "jp", "gb", "za", "us"];
  const cards = Object.fromEntries(due.map((code, i) => [code, { ...presented, e: i + 1, n: now - i * 10_000 }]));
  const random = t.mock.method(Math, "random", () => 0);
  for (const mode of ["daily", "weak", "stage"]) {
    const opts = { ...plan, mode, newPerSession: 0, stageId: 1 };
    random.mock.mockImplementation(() => 0);
    const first = codes(buildStudyQueue(cards, opts));
    random.mock.mockImplementation(() => 0.999);
    const second = codes(buildStudyQueue(cards, opts));
    assert.deepEqual(new Set(first), new Set(due));
    assert.deepEqual(new Set(second), new Set(due));
    assert.notDeepEqual(first, second);
  }
});

test("prática livre prioriza as que ainda estão em aprendizado e completa o fluxo se houver poucas", () => {
  const cards = Object.fromEntries(
    FLAGS.map(({ c }, i) => [c, { ...presented, state: i < 8 ? "aprendendo" : "dominada" }])
  );
  const firstEight = FLAGS.slice(0, 8).map(({ c }) => c);
  assert.deepEqual(new Set(codes(buildStudyQueue(cards, plan))), new Set(firstEight));
  for (const c of firstEight.slice(1)) cards[c].state = "dominada";
  const queue = codes(buildStudyQueue(cards, plan));
  assert.equal(new Set(queue).size, 8);
  assert.ok(queue.includes(firstEight[0]));
});

test("país citado aparece mais cedo; repetição do mesmo palpite conta sem consumir mais vagas", () => {
  const { suggested } = summarizeConfusions([
    { flagCode: "ir", answerCode: "tm" },
    { flagCode: "uz", answerCode: "tm" },
    { flagCode: "sd", answerCode: "td" },
    { flagCode: "tm", answerCode: "tm" }
  ]);
  const intro = (steps) => steps.filter((step) => step.kind === "intro");
  assert.deepEqual(codes(intro(buildStudyQueue({}, { ...plan, suggested }))), ["tm", "td", "br", "jp"]);
  const cards = { tm: applyReview(undefined, "introduced", now) };
  assert.deepEqual(codes(intro(buildStudyQueue(cards, { ...plan, suggested }))), ["td", "br", "jp", "gb"]);
  assert.ok(!codes(buildStudyQueue({}, { ...plan, mode: "stage", stageId: 1, suggested })).includes("tm"));
});

test("retestes e continuações respeitam a pergunta anterior, inclusive com um único país restante", () => {
  const steps = ["br", "br", "jp", "jp", "ca", "br"].map((code, i) => ({ uid: String(i), code }));
  const spaced = spaceStudySteps(steps, "br");
  noConsecutive(spaced, "br");
  assert.deepEqual(codes(spaced), ["jp", "br", "jp", "br", "ca", "br"]);
  assert.deepEqual(spaceStudySteps([steps[0]], "br"), []);
  for (const mode of ["daily", "extra-new", "family", "stage", "single"]) {
    const queue = buildStudyQueue({}, { ...plan, mode, familyId: "azul-e-amarelo", stageId: 1, singleCode: "br" });
    assert.ok(queue.length > 0);
    noConsecutive(queue);
  }
  const seen = Object.fromEntries(FLAGS.filter((f) => f.c !== "tm").map((f) => [f.c, applyReview(undefined, "known", now)]));
  assert.deepEqual(codes(buildStudyQueue(seen, plan)), ["tm"]);
});

test("o estudo continua quando não há novas ou só vence a bandeira da última pergunta", () => {
  const scheduled = applyReview(undefined, "known", now);
  const cards = Object.fromEntries(FLAGS.map(({ c }) => [c, scheduled]));
  cards.br = { ...scheduled, n: now };
  assert.deepEqual(codes(buildStudyQueue(cards, plan)), ["br"]);

  for (const mode of ["daily", "extra-new"]) {
    const steps = buildStudyQueue(cards, { ...plan, mode, previousCode: "br" });
    assert.equal(steps.length, 8);
    noConsecutive(steps, "br");
  }
  assert.deepEqual(codes(buildStudyQueue(cards, { ...plan, mode: "extra-new" })), ["br"]);
});

test("apresentação fica registrada sem erro; o cartão preserva revisão subsegundo", () => {
  const taught = applyReview(undefined, "introduced", now);
  assert.equal(taught.lapses, 0);
  assert.equal(taught.reps, 0);
  const reviewed = applyReview(taught, "mc_correct", now + 100);
  assert.equal(reviewed.reps, 1);
  assert.equal(parseCardsJson(serializeCardsJson({ br: reviewed })).br.t, now + 100);
});

const FSRS_W = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614,
  0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542
];

test("FSRS-6 bate com a fórmula em S0, R, intervalo e nas estabilidades de Good e Again", () => {
  const decay = FSRS_W[20];
  const factor = 0.9 ** (-1 / decay) - 1;
  assert.equal(stability0(3), FSRS_W[2]);

  const elapsed = 4;
  const stability = 4;
  const recall = (1 + (factor * elapsed) / stability) ** -decay;
  assert.ok(Math.abs(retrievability(elapsed, stability) - recall) < 1e-6);
  assert.ok(Math.abs(retrievability(stability, stability) - 0.9) < 1e-5);

  const interval = (stability / factor) * (0.9 ** (-1 / decay) - 1);
  assert.equal(intervalAtRetention(stability, 0.9), Math.max(1, Math.round(interval)));

  const difficulty = 5;
  const good =
    stability *
    (1 +
      Math.exp(FSRS_W[8]) *
        (11 - difficulty) *
        stability ** -FSRS_W[9] *
        (Math.exp((1 - recall) * FSRS_W[10]) - 1));
  const afterGood = nextMemory({ stability, difficulty }, elapsed, 3);
  assert.ok(Math.abs(afterGood.stability - good) < 1e-5);

  const againS = 0.212;
  const sinc = againS ** -FSRS_W[19] * Math.exp(FSRS_W[17] * (1 - 3 + FSRS_W[18]));
  const afterAgain = nextMemory({ stability: againS, difficulty: 6.4133 }, 0, 1);
  assert.ok(Math.abs(afterAgain.stability - againS * sinc) < 1e-5);
  assert.ok(afterAgain.stability < againS);
});

test("cartões v2 sobrevivem à gravação, e o formato antigo sem versão é ignorado", () => {
  const card = applyReview(undefined, "correct", now - DAY_MS);
  const stored = parseCardsJson(serializeCardsJson({ br: card })).br;
  assert.equal(stored.t, card.t);
  assert.equal(stored.n, card.n);
  assert.equal(stored.state, card.state);
  assert.deepEqual(parseCardsJson('{"br":[2.6,1,1795910000,1796270000,1,0]}'), {});
  const legacy = stored;

  const early = { ...legacy, state: "revisando", reps: 2, t: now - DAY_MS, n: now + 1000 };
  const later = { ...legacy, state: "dominada", reps: 5, stability: 30, t: now - DAY_MS, n: now + 10 * DAY_MS };
  const merged = mergeCardsMaps({ br: early }, { br: later }).br;
  assert.equal(merged.state, "dominada");
  assert.equal(merged.reps, 5);
  assert.equal(merged.n, early.n);
});

test("errar o par indiscernível ou da mesma família antecipa só o vencimento", () => {
  const base = applyReview(undefined, "known", now - 5 * DAY_MS);
  const cards = {
    ro: { ...base, n: now + 8 * DAY_MS },
    td: { ...base, n: now + 8 * DAY_MS, stability: 12.5 },
    id: { ...base, n: now + 6 * DAY_MS },
    mc: { ...base, n: now + 6 * DAY_MS, stability: 7 },
    br: { ...base, n: now + 9 * DAY_MS, stability: 9 }
  };
  const confused = applyStudyAnswer(cards, "ro", "wrong", now, "td");
  assert.equal(confused.td.stability, 12.5);
  assert.equal(confused.td.lapses, cards.td.lapses);
  assert.equal(confused.td.reps, cards.td.reps);
  assert.equal(confused.td.difficulty, cards.td.difficulty);
  assert.equal(confused.td.n, now + RELEARN_DELAY_MS);
  assert.equal(confused.ro.n, now + RELEARN_DELAY_MS);
  assert.equal(confused.ro.lapses, cards.ro.lapses + 1);

  const family = applyStudyAnswer(cards, "id", "wrong", now, "mc");
  assert.equal(areIndiscernible("id", "mc"), false);
  assert.equal(family.mc.stability, 7);
  assert.equal(family.mc.lapses, cards.mc.lapses);
  assert.equal(family.mc.n, now + RELEARN_DELAY_MS);

  const unrelated = applyStudyAnswer(cards, "ro", "wrong", now, "br");
  assert.equal(unrelated.br.n, cards.br.n);
  assert.equal(unrelated.br.stability, 9);

  const newer = { ...cards, td: { ...cards.td, t: now + 1 } };
  assert.equal(applyStudyAnswer(newer, "ro", "wrong", now, "td").td, newer.td);
});

test("Good aumenta o intervalo e Again no mesmo dia não usa a estabilidade longa", () => {
  const taught = applyReview(undefined, "introduced", now);
  const goodSoon = applyReview(taught, "correct", now + 60_000);
  assert.ok(goodSoon.n - (now + 60_000) > taught.n - now);

  const reviewed = {
    stability: 4,
    difficulty: 5,
    t: now - 4 * DAY_MS,
    n: now,
    reps: 3,
    lapses: 0,
    state: "revisando"
  };
  const good = applyReview(reviewed, "correct", now);
  assert.ok(good.stability > reviewed.stability);
  assert.ok(good.n - now > reviewed.n - reviewed.t);

  const again = applyReview(taught, "wrong", now + 60_000);
  assert.equal(again.n, now + 60_000 + RELEARN_DELAY_MS);
  const short = nextMemory({ stability: taught.stability, difficulty: taught.difficulty }, 0, 1);
  const long = nextMemory({ stability: taught.stability, difficulty: taught.difficulty }, 4, 1);
  assert.equal(again.stability, short.stability);
  assert.notEqual(again.stability, long.stability);
});

test("o fuzz é estável ao reaplicar respostas e mantém o intervalo inteiro do FSRS", () => {
  const br = applyStudyAnswer({}, "br", "known", now).br;
  const jp = applyStudyAnswer({}, "jp", "known", now).jp;
  assert.deepEqual(applyStudyAnswer({}, "br", "known", now).br, br);
  assert.equal(br.stability, jp.stability);
  assert.notEqual(br.n, jp.n);

  const hard = applyStudyAnswer({}, "br", "mc_correct", now).br;
  assert.equal(Math.floor((hard.n - now) / DAY_MS), 1);
  const long = applyReview({ ...br, t: now - 200 * DAY_MS, stability: 200 }, "correct", now);
  assert.equal(Math.floor((long.n - now) / DAY_MS), intervalAtRetention(long.stability));
  assert.ok(long.n - now > 180 * DAY_MS);
});

test("a fila de bandeiras novas continua pedagógica e não segue o FSRS", () => {
  const order = FLAGS.map((flag) => flag.c);
  assert.deepEqual(selectNew(order, {}, 4), order.slice(0, 4));
  const seen = order.slice(0, 10);
  const heavy = Object.fromEntries(seen.map((code) => [code, { ...applyReview(undefined, "known", now), stability: 80 }]));
  const light = Object.fromEntries(seen.map((code) => [code, applyReview(undefined, "introduced", now)]));
  assert.deepEqual(selectNew(order, heavy, 4), selectNew(order, light, 4));
  const intros = (cards) => codes(buildStudyQueue(cards, plan).filter((step) => step.kind === "intro"));
  assert.deepEqual(intros(heavy), intros(light));
  assert.deepEqual(intros({}), order.slice(0, plan.newPerSession));
});

test("a janela de 200 erros segue o horário original, conserva repetições e usa uma string curta", () => {
  const errors = Array.from({ length: 250 }, (_, i) => ({
    flagCode: "cd",
    answerCode: i > 100 ? "cg" : "st",
    atMs: now + i
  }));
  const log = encodeMistakes([...errors.reverse(), { flagCode: "br", answerCode: "pt", atMs: now - 500 }]);
  const decoded = decodeMistakes(log);
  assert.equal(decoded.length, 200);
  assert.ok(Buffer.byteLength(log) < 2_700);
  assert.deepEqual(decoded, recentMistakes(errors));
  assert.equal(summarizeConfusions(decoded).suggested[0], "cg");
});
