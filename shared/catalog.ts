// Catálogo das 193 bandeiras da ONU (fonte em data/catalog.json e data/hooks.json).
// No navegador, é carregado via CDN com cache em localStorage (client/catalog-loader.ts);
// nos testes, é hidratado direto dos arquivos em data/.

export interface StageInfo {
  id: number;
  nome: string;
  codigos: readonly string[];
}

export interface FlagCompact {
  c: string;
  n: string;
  a?: readonly string[];
  r: string;
  sr: string;
  st: number;
  o: number;
  cl: string;
  g?: readonly string[];
  v: readonly string[];
}

export interface FamilyInfo {
  id: string;
  nome: string;
  membros: readonly string[];
  traco: Readonly<Record<string, string>>;
}

export interface RawCatalogData {
  stages: readonly (readonly [number, string, string])[];
  visualGroups: string;
  comparisons: Readonly<Record<string, readonly [string, string]>>;
  flags: readonly Omit<FlagCompact, "g">[];
  families: readonly FamilyInfo[];
  neighborhoods: readonly FamilyInfo[];
  nameNotes: readonly { code: string; name: string; note: string }[];
  flagLookalikes: readonly (readonly string[])[];
  nameLookalikes: readonly (readonly string[])[];
}

export const INDISCERNIBLE_PAIRS: readonly (readonly [string, string])[] = [["ro", "td"]];
export const TOTAL_FLAGS = 193;

export let STAGES: readonly StageInfo[] = [];
export let FLAG_CODES: readonly string[] = [];
let CODE_SET: ReadonlySet<string> = new Set();
export let VISUAL_GROUPS: Readonly<Record<string, readonly string[]>> = {};
export let FLAGS: readonly FlagCompact[] = [];
export let FAMILIES: readonly FamilyInfo[] = [];
export let NEIGHBORHOODS: readonly FamilyInfo[] = [];
export let FLAG_HOOKS: Readonly<Record<string, string>> = {};
export let CATALOG_EXTRAS: {
  nameNotes: readonly { code: string; name: string; note: string }[];
  flagLookalikes: readonly (readonly string[])[];
  nameLookalikes: readonly (readonly string[])[];
  comparisons: Readonly<Record<string, readonly [string, string]>>;
} = { nameNotes: [], flagLookalikes: [], nameLookalikes: [], comparisons: {} };
export let FLAG_BY_CODE: ReadonlyMap<string, FlagCompact> = new Map();
export let FAMILY_BY_ID: ReadonlyMap<string, FamilyInfo> = new Map();

export function isFlagCode(code: string): boolean {
  return CODE_SET.has(code);
}

export function isCatalogReady(): boolean {
  return FLAGS.length > 0;
}

export function hydrateCatalog(data: RawCatalogData, hooks: Readonly<Record<string, string>>): void {
  STAGES = data.stages.map(([id, nome, codigos]) => ({ id, nome, codigos: codigos.split(" ") }));
  FLAG_CODES = STAGES.flatMap((s) => s.codigos);
  CODE_SET = new Set(FLAG_CODES);
  const groups: Record<string, string[]> = {};
  for (const entry of data.visualGroups.split(";")) {
    const [id, members] = entry.split(":");
    for (const code of members.split(" ")) (groups[code] ??= []).push(id);
  }
  VISUAL_GROUPS = groups;
  FLAGS = data.flags.map((f) => (VISUAL_GROUPS[f.c] ? { ...f, g: VISUAL_GROUPS[f.c] } : f));
  FAMILIES = data.families;
  NEIGHBORHOODS = data.neighborhoods;
  FLAG_HOOKS = hooks;
  CATALOG_EXTRAS = {
    nameNotes: data.nameNotes,
    flagLookalikes: data.flagLookalikes,
    nameLookalikes: data.nameLookalikes,
    comparisons: data.comparisons
  };
  FLAG_BY_CODE = new Map(FLAGS.map((f) => [f.c, f]));
  FAMILY_BY_ID = new Map(FAMILIES.map((f) => [f.id, f]));
}

export const REGIONS = ["Américas", "Europa", "Ásia", "África", "Oceania"] as const;

export type FlagWidth = 80 | 160 | 320 | 640;

export function flagImageUrl(code: string, width: FlagWidth = 640): string {
  return `https://flagcdn.com/w${width}/${code}.webp`;
}

export function flagFallbackUrl(code: string): string {
  return `https://flagcdn.com/${code}.svg`;
}
