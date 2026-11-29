// Dados gerados a partir de bdcdo/bandeiras (193 Estados-membros da ONU) com ordem pedagógica revisada em 6 etapas,
// cada uma misturando os cinco continentes. A fonte editável fica em data/catalog.json e data/hooks.json;
// o bundle leva a versão comprimida (shared/catalog-pack.ts), gerada por scripts/pack-catalog.mjs.
import { CATALOG_PACK } from "./catalog-pack";
import { VISUAL_GROUPS } from "./codes";
import { unpackText } from "./inflate";

export interface FlagCompact {
  /** Código ISO 3166-1 alpha-2 */
  c: string;
  /** Nome oficial em pt-BR */
  n: string;
  /** Aliases aceitos na recordação */
  a?: readonly string[];
  /** Continente / região M49 */
  r: string;
  /** Sub-região M49 */
  sr: string;
  /** Etapa pedagógica (1..6) */
  st: number;
  /** Ordem pedagógica global (1..193) */
  o: number;
  /** Classe visual */
  cl: string;
  /** IDs das famílias visuais */
  g?: readonly string[];
  /** 6 vizinhos visuais mais próximos */
  v: readonly string[];
}

export interface FamilyInfo {
  id: string;
  nome: string;
  membros: readonly string[];
  traco: Readonly<Record<string, string>>;
}

export { STAGES, TOTAL_FLAGS, type StageInfo } from "./codes";

type FlagRow = readonly [
  code: string, name: string, region: string, subregion: string, stage: number,
  order: number, visualClass: string, neighbors: string, aliases: readonly string[] | null
];

interface CatalogPayload {
  flags: readonly Omit<FlagCompact, "g">[];
  families: readonly FamilyInfo[];
  neighborhoods: readonly FamilyInfo[];
  hooks: Readonly<Record<string, string>>;
  nameNotes: readonly { code: string; name: string; note: string }[];
  flagLookalikes: readonly (readonly string[])[];
  nameLookalikes: readonly (readonly string[])[];
}

export function unpackCatalog(packed: string): CatalogPayload {
  const { flags, hooks, ...extras } = JSON.parse(unpackText(packed)) as
    Omit<CatalogPayload, "flags" | "hooks"> & { flags: readonly FlagRow[]; hooks: readonly string[] };

  return {
    ...extras,
    flags: flags.map(([c, n, r, sr, st, o, cl, neighbors, a]) => ({
      c, n, r, sr, st, o, cl, v: neighbors.match(/../g) ?? [], ...(a ? { a } : {})
    })),
    hooks: Object.fromEntries(flags.map(([code], index) => [code, hooks[index]]))
  };
}

const CATALOG = unpackCatalog(CATALOG_PACK);

export const FLAGS: readonly FlagCompact[] = CATALOG.flags.map((f) => (VISUAL_GROUPS[f.c] ? { ...f, g: VISUAL_GROUPS[f.c] } : f));

export const FAMILIES: readonly FamilyInfo[] = CATALOG.families;

export const NEIGHBORHOODS: readonly FamilyInfo[] = CATALOG.neighborhoods;

/** Dica de memória de cada bandeira (data/hooks.json). */
export const FLAG_HOOKS: Readonly<Record<string, string>> = CATALOG.hooks;

/** Tabelas curadas usadas por srs.ts: nomes antigos e grupos de bandeiras e nomes parecidos. */
export const CATALOG_EXTRAS = {
  nameNotes: CATALOG.nameNotes,
  flagLookalikes: CATALOG.flagLookalikes,
  nameLookalikes: CATALOG.nameLookalikes
};

export const FLAG_BY_CODE: ReadonlyMap<string, FlagCompact> = new Map(FLAGS.map((f) => [f.c, f]));
export const FAMILY_BY_ID: ReadonlyMap<string, FamilyInfo> = new Map(FAMILIES.map((f) => [f.id, f]));

export const REGIONS = ["Américas", "Europa", "Ásia", "África", "Oceania"] as const;

/** Larguras que o flagcdn oferece; cada tamanho de tela pede só o necessário. */
export type FlagWidth = 80 | 160 | 320 | 640;

/** Bandeira em WebP (poucos KB), de um CDN rápido e com todas as 193. */
export function flagImageUrl(code: string, width: FlagWidth = 640): string {
  return `https://flagcdn.com/w${width}/${code}.webp`;
}

export function flagFallbackUrl(code: string): string {
  return `https://flagcdn.com/${code}.svg`;
}
