import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { deflateRawSync } from "node:zlib";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith(".ts") && /^\.{1,2}\//.test(specifier) && !specifier.endsWith(".ts")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  }
});

const { inflateRaw, unpackText } = await import("../shared/inflate.ts");
const { CATALOG_PACK } = await import("../shared/catalog-pack.ts");
const { FAMILIES, FLAG_HOOKS, FLAGS, NEIGHBORHOODS } = await import("../shared/catalog.ts");
const { FLAG_CODES, STAGES, VISUAL_GROUPS } = await import("../shared/codes.ts");
const { catalogPayload } = await import("../scripts/pack-catalog.mjs");

test("o pacote comprimido está em dia com data/catalog.json e data/hooks.json", () => {
  assert.deepEqual(
    JSON.parse(unpackText(CATALOG_PACK)),
    catalogPayload(),
    "Rode node scripts/pack-catalog.mjs depois de editar data/."
  );
});

test("o descompactador reproduz o que o zlib comprime, em todos os tipos de bloco", () => {
  const text = Buffer.from(JSON.stringify(catalogPayload()));
  const samples = [Buffer.alloc(0), Buffer.from("São Tomé e Príncipe"), Buffer.from("ab".repeat(40_000)), randomBytes(70_000), text];
  for (const sample of samples) {
    for (const level of [0, 1, 9]) {
      for (const strategy of [0, 2, 3, 4]) {
        const packed = deflateRawSync(sample, { level, strategy });
        assert.ok(Buffer.from(inflateRaw(new Uint8Array(packed))).equals(sample));
      }
    }
  }
});

test("catálogo e núcleo do servidor descrevem as mesmas 193 bandeiras", () => {
  assert.deepEqual(FLAGS.map((f) => f.c), FLAG_CODES);
  assert.equal(Object.keys(FLAG_HOOKS).length, 193);
  for (const flag of FLAGS) {
    assert.ok(FLAG_HOOKS[flag.c], `sem dica: ${flag.c}`);
    assert.equal(STAGES.find((s) => s.id === flag.st).codigos.includes(flag.c), true);
    assert.deepEqual(flag.g, VISUAL_GROUPS[flag.c]);
  }
  for (const family of [...FAMILIES, ...NEIGHBORHOODS]) {
    for (const code of family.membros) assert.ok(FLAG_CODES.includes(code), `${family.id}: ${code}`);
  }
});
