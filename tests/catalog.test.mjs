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

const rawData = JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8"));
const rawHooks = JSON.parse(readFileSync(new URL("../data/hooks.json", import.meta.url), "utf8"));
catalog.hydrateCatalog(rawData, rawHooks);

test("catálogo em data/ cobre as mesmas 193 bandeiras com dicas e famílias válidas", () => {
  assert.equal(catalog.isCatalogReady(), true);
  assert.deepEqual(catalog.FLAGS.map((f) => f.c), catalog.FLAG_CODES);
  assert.equal(Object.keys(catalog.FLAG_HOOKS).length, 193);
  for (const flag of catalog.FLAGS) {
    assert.ok(catalog.FLAG_HOOKS[flag.c], `sem dica: ${flag.c}`);
    assert.equal(catalog.STAGES.find((s) => s.id === flag.st).codigos.includes(flag.c), true);
    assert.deepEqual(flag.g, catalog.VISUAL_GROUPS[flag.c]);
  }
  for (const family of [...catalog.FAMILIES, ...catalog.NEIGHBORHOODS]) {
    for (const code of family.membros) assert.ok(catalog.FLAG_CODES.includes(code), `${family.id}: ${code}`);
  }
});
