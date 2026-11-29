import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "lakebed/client") {
      return nextResolve("data:text/javascript,export const getIdentity=()=>globalThis.testIdentity", context);
    }
    if (specifier === "preact/hooks") {
      return nextResolve("data:text/javascript,export const useEffect=()=>{};export const useState=()=>{}", context);
    }
    return nextResolve(specifier, context);
  }
});

const storage = new Map();
Object.defineProperty(globalThis, "localStorage", { value: {
  get length() { return storage.size; },
  key: (i) => [...storage.keys()][i] ?? null,
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key)
}});
globalThis.location = new URL("https://bandeiras.example/estudar");
globalThis.window = new EventTarget();
globalThis.document = Object.assign(new EventTarget(), { visibilityState: "hidden" });
globalThis.testIdentity = { userId: null }; // O visitante real usa cookie, sem credencial nesta API.

const { bindOutbox, clearOutbox, enqueueAnswer, flushOutbox } = await import("../client/outbox.ts");
const correct = { code: "br", outcome: "correct" };
const acknowledge = (body) => Response.json({ ids: body.answers.map(({ id }) => id) });
const entries = (owner) => [...storage.keys()].filter((k) => k.startsWith(`bandeiras:v1:outbox:${owner}:answer:`));

test("visitante trabalha localmente e só confirma ao sair; falha preserva a fila para reabertura", async () => {
  const posts = [];
  globalThis.fetch = async (_, request) => {
    posts.push(request);
    throw new TypeError("Offline");
  };
  bindOutbox("guest-a", false);
  enqueueAnswer(correct);
  enqueueAnswer({ code: "jp", outcome: "known" });
  assert.equal(posts.length, 0);
  assert.equal(entries("guest-a").length, 2);
  assert.equal(await flushOutbox(), false);
  assert.equal(posts.length, 1);
  assert.equal(entries("guest-a").length, 2);
  assert.ok(posts[0].keepalive);
  assert.equal(posts[0].headers["X-Lakebed-Token"], undefined);

  bindOutbox(null, false);
  globalThis.fetch = async (_, request) => {
    const body = JSON.parse(request.body);
    assert.equal(body.ownerId, "guest-a");
    assert.equal(body.answers.length, 2);
    return acknowledge(body);
  };
  bindOutbox("guest-a", false);
  assert.equal(await flushOutbox(), true);
  assert.equal(entries("guest-a").length, 0);
});

test("confirmação antiga só apaga o lote da pessoa que enviou", async () => {
  let release;
  globalThis.fetch = async (_, request) => {
    const body = JSON.parse(request.body);
    assert.equal(body.ownerId, "guest-b");
    return new Promise((resolve) => { release = () => resolve(acknowledge(body)); });
  };
  bindOutbox("guest-b", false);
  enqueueAnswer(correct);
  const sending = flushOutbox();

  bindOutbox("account-c", true);
  enqueueAnswer({ code: "jp", outcome: "known" });
  release();
  await sending;
  assert.equal(entries("guest-b").length, 0);
  assert.equal(entries("account-c").length, 1);

  globalThis.testIdentity = { userId: "account-c", token: "token-ficticio" };
  globalThis.fetch = async (_, request) => {
    const body = JSON.parse(request.body);
    assert.equal(request.headers["X-Lakebed-Token"], "token-ficticio");
    assert.deepEqual(body.answers.map((answer) => answer.code), ["jp"]);
    return acknowledge(body);
  };
  assert.equal(await flushOutbox(), true);
});

test("carrega a fila gravada pelo cliente anterior e mantém respostas sem confirmação", async () => {
  const legacyKey = "bandeiras:v1:outbox:guest-d";
  storage.set(legacyKey, JSON.stringify([{ ...correct, id: "id-legado", at: Date.now(), tz: 180, answer: "conteúdo antigo" }]));
  globalThis.fetch = async (_, request) => {
    const { answers } = JSON.parse(request.body);
    assert.equal(answers.length, 1);
    assert.equal(answers[0].id, "id-legado");
    return Response.json({ ids: [] });
  };
  bindOutbox("guest-d", false);
  assert.equal(await flushOutbox(), false);
  assert.equal(storage.has(legacyKey), false);
  assert.equal(entries("guest-d").length, 1);
});

test("reset só descarta as respostas anteriores ao pedido da pessoa que o iniciou", (t) => {
  bindOutbox("guest-reset", false);
  let now = 123;
  t.mock.method(Date, "now", () => now);
  const before = enqueueAnswer(correct);
  now++;
  const later = enqueueAnswer({ code: "jp", outcome: "known" });
  clearOutbox("outra-pessoa", Infinity);
  assert.equal(entries("guest-reset").length, 2);
  clearOutbox("guest-reset", before.at);
  assert.deepEqual(entries("guest-reset").map(key => JSON.parse(storage.get(key)).id), [later.id]);
  clearOutbox("guest-reset", later.at);
  assert.equal(entries("guest-reset").length, 0);
});
