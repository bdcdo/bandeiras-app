// Núcleo do catálogo usado pelo servidor: códigos, etapas, famílias visuais e pares indiscerníveis.
// Fica separado de catalog.ts porque o servidor carrega o texto de cada arquivo que importa.

export interface StageInfo {
  id: number;
  nome: string;
  codigos: readonly string[];
}

/** Etapas pedagógicas: id, nome e códigos na ordem de estudo. */
const STAGE_ROWS: readonly (readonly [number, string, string])[] = [
  [1, "Primeiros ícones", "br jp gb za us au ca kr ke fr np ao al mx nz bd eg bb in jm"],
  [2, "Âncoras", "mz ba cn kh ar kp sc it pg bt ng ge cl mk pt lk gh cy uy ws tm ma ch se et tl cv dk sa"],
  [3, "Novos símbolos", "tz id ph gd mh dz de tr co so ki es il rw cu gr vn na pe ru ug pk zw ua bo vu th zm no ir mw pa fi bf lb do cd pl jo cm ie fj ve gw qa"],
  [4, "Primeiros pares", "be st ec ae nl ci kz ag tn hr ml to mn at lc gn sg hu sd hn uz ro sn sv mu my fm is er ni bg iq ls rs sy ss gt sz cz kg py pw bi"],
  [5, "Pares difíceis", "ee ye lr cr lv om ne lt mr bs bh td sk nr am tt bj lu az tg dm mc sl mm si gm ht ga sb me"],
  [6, "Fechando as 193", "gy cg la md cf kw bz by dj af mg ad sr tv ly tj li kn bw bn mt gq vc mv sm km"]
];

export const STAGES: readonly StageInfo[] = STAGE_ROWS.map(([id, nome, codigos]) => ({ id, nome, codigos: codigos.split(" ") }));

/** Os 193 códigos na ordem pedagógica. */
export const FLAG_CODES: readonly string[] = STAGES.flatMap((s) => s.codigos);
const CODE_SET: ReadonlySet<string> = new Set(FLAG_CODES);
export const TOTAL_FLAGS = FLAG_CODES.length;

export function isFlagCode(code: string): boolean {
  return CODE_SET.has(code);
}

/** Famílias visuais e seus membros, compactadas: "família:código código;…". A ordem preserva a família principal de cada bandeira. */
const VISUAL_FAMILY_MEMBERS = "listras-com-cantao:us uy gr my lr tg;union-jack-no-cantao:au nz fj tv;vermelho-branco-vermelho:ca pe lb at lv;preto-vermelho-verde:ke mw af ly;vermelho-e-preto:ao al pg tt;verde-branco-vermelho:mx it ir hu bg tj;pan-arabe-horizontal:eg iq sy ye;verde-branco-laranja:in ie ci ne;aspa:jm bi;estrela-amarela-em-vermelho:cn vn;azul-branco-azul:ar hn sv ni gt;diagonal-africana:sc tz na cd cg;cruz-centrada:ge ch do to;tricolor-vermelho-amarelo-verde:gh et bo lt mm;crescente-em-verde:tm pk mr mv;cruz-nordica:se dk no fi is;vermelho-e-branco:id pl sg mc mt;triangulo-e-listras:ph cu cz;preto-amarelo-vermelho:de ug be;crescente-em-vermelho:tr tn;gra-colombia:co ve ec;azul-claro-com-simbolo:so kz fm pw bw;verde-azul-com-faixa-clara:rw uz ls sl gm ga;pan-eslava:ru hr rs sk si;vermelho-branco-azul-horizontal:th nl py cr lu;pan-arabe-com-triangulo:jo ae sd ss om kw;pan-africana-vertical:cm ml gn sn;faixa-vertical-no-mastro:gw bj mg;serrilhada:qa bh;azul-amarelo-vermelho-vertical:ro td md ad;azul-e-vermelho-horizontal:ht li;aguia-em-vermelho:al me;azul-e-amarelo:bb ba se ua kz pw;azul-branco-vermelho-branco-azul:kh kp th cr;crescente-com-faixas-1:dz az ly;crescente-com-faixas-2:uz my km;diagonal-com-faixa-preta:tt kn;disco-central:jp kr bd pw la";

/** IDs das famílias visuais de cada bandeira; a primeira é a principal. */
export const VISUAL_GROUPS: Readonly<Record<string, readonly string[]>> = (() => {
  const groups: Record<string, string[]> = {};
  for (const entry of VISUAL_FAMILY_MEMBERS.split(";")) {
    const [id, members] = entry.split(":");
    for (const code of members.split(" ")) (groups[code] ??= []).push(id);
  }
  return groups;
})();

/** Pares de bandeiras praticamente iguais. */
export const INDISCERNIBLE_PAIRS: readonly (readonly [string, string])[] = [["ro","td"]];
