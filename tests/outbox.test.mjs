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
globalThis.testIdentity = { userId: null };

const { bindOutbox, clearOutbox, enqueueAnswer, flushOutbox } = await import("../client/outbox.ts");
const sampleCard = [5, 5, Date.now(), Date.now() + 86_400_000, 1, 0, "revisando"];
const correct = { code: "br", outcome: "correct", card: sampleCard };
const acknowledge = (body) => Response.json({ ids: body.ids });
const entries = (owner) => [...storage.keys()].filter((k) => k.startsWith(`bandeiras:v1:outbox:${owner}:answer:`));

test("visitante trabalha localmente e envia lote agregado ao sair; falha preserva a fila", async () => {
  const posts = [];
  globalThis.fetch = async (_, request) => {
    posts.push(request);
    throw new TypeError("Offline");
  };
  bindOutbox("guest-a", false);
  enqueueAnswer(correct);
  enqueueAnswer({ code: "jp", outcome: "known", card: sampleCard });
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
    assert.equal(body.ids.length, 2);
    assert.equal(body.reviews, 2);
    assert.equal(body.correct, 2);
    assert.ok(body.cards.br && body.cards.jp);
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
  enqueueAnswer({ code: "jp", outcome: "known", card: sampleCard });
  release();
  await sending;
  assert.equal(entries("guest-b").length, 0);
  assert.equal(entries("account-c").length, 1);

  globalThis.testIdentity = { userId: "account-c", token: "token-ficticio" };
  globalThis.fetch = async (_, request) => {
    const body = JSON.parse(request.body);
    assert.equal(request.headers["X-Lakebed-Token"], "token-ficticio");
    assert.deepEqual(Object.keys(body.cards), ["jp"]);
    return acknowledge(body);
  };
  assert.equal(await flushOutbox(), true);
});

test("reset só descarta as respostas anteriores ao pedido da pessoa que o iniciou", (t) => {
  bindOutbox("guest-reset", false);
  let now = 123;
  t.mock.method(Date, "now", () => now);
  const before = enqueueAnswer(correct);
  now++;
  const later = enqueueAnswer({ code: "jp", outcome: "known", card: sampleCard });
  clearOutbox("outra-pessoa", Infinity);
  assert.equal(entries("guest-reset").length, 2);
  clearOutbox("guest-reset", before.at);
  assert.deepEqual(entries("guest-reset").map((key) => JSON.parse(storage.get(key)).id), [later.id]);
  clearOutbox("guest-reset", later.at);
  assert.equal(entries("guest-reset").length, 0);
});
