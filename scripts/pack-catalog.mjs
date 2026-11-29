// Comprime data/catalog.json e data/hooks.json em shared/catalog-pack.ts.
// Rode depois de editar esses arquivos: node scripts/pack-catalog.mjs
// O artefato de deploy do Lakebed tem limite de tamanho, e o texto comprimido ocupa um quarto do original.
import { readFileSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";

const root = new URL("..", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));

export function catalogPayload() {
  return { ...read("data/catalog.json"), hooks: read("data/hooks.json") };
}

export function packCatalog() {
  const { flags, hooks, ...extras } = catalogPayload();
  if (Object.keys(hooks).length !== flags.length || flags.some(({ c }) => typeof hooks[c] !== "string")) {
    throw new Error("O catálogo deve ter uma dica por bandeira.");
  }
  const json = JSON.stringify({
    ...extras,
    flags: flags.map(({ c, n, r, sr, st, o, cl, v, a }) => [c, n, r, sr, st, o, cl, v.join(""), a]),
    hooks: flags.map(({ c }) => hooks[c])
  });
  return deflateRawSync(json, { level: 9, memLevel: 6 }).toString("base64");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const packed = packCatalog();
  writeFileSync(
    new URL("shared/catalog-pack.ts", root),
    "// Gerado por scripts/pack-catalog.mjs a partir de data/catalog.json e data/hooks.json. Não edite à mão.\n" +
      `export const CATALOG_PACK = "${packed}";\n`
  );
  console.log(`shared/catalog-pack.ts: ${packed.length} caracteres`);
}
