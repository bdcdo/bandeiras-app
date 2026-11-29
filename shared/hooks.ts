import { FLAG_HOOKS } from "./catalog";

/**
 * Uma âncora de memória por bandeira (texto em data/hooks.json): o detalhe que identifica o desenho e, quando ajuda,
 * a história ou o significado por trás dele. Aparece ao conhecer a bandeira e ao errar.
 * Frases curtas, uma ideia só, para ler de relance no celular.
 */
export { FLAG_HOOKS };

/** Âncora de memória de uma bandeira (todas as 193 têm uma). */
export function flagHook(code: string): string | undefined {
  return FLAG_HOOKS[code];
}

const COMPARISONS: Record<string, readonly [string, string]> = {
  "ci:ie": ["Na Costa do Marfim, a faixa da esquerda é laranja.", "Na Irlanda, a faixa da esquerda é verde."],
  "uz:kg": [FLAG_HOOKS.uz, FLAG_HOOKS.kg],
  "cd:cg": ["O Congo Democrático tem fundo azul, estrela amarela no canto e faixa vermelha.", "A República do Congo tem faixa amarela entre o verde e o vermelho."],
  "hn:sv": ["Honduras tem cinco estrelas azuis na faixa branca.", "El Salvador tem um brasão com uma coroa verde de louros na faixa branca."],
  "ni:sv": ["Na Nicarágua, o triângulo é cercado por letras douradas.", "Em El Salvador, o triângulo é cercado por louros verdes."],
  "gt:sv": ["A Guatemala tem faixas verticais e um quetzal no brasão.", "El Salvador tem faixas horizontais e um triângulo cercado de louros."],
  "kp:kr": ["A Coreia do Norte tem uma estrela vermelha sobre um círculo branco, na faixa vermelha.", "A Coreia do Sul tem um círculo vermelho e azul entre quatro grupos de traços pretos."],
  "sk:si": ["A Eslováquia tem uma cruz dupla branca sobre três montes.", "A Eslovênia tem um monte branco de três picos e três estrelas douradas."],
  "ng:ne": ["A Nigéria tem faixas verticais verdes e brancas.", "O Níger tem um círculo laranja entre faixas horizontais."],
  "at:au": ["A Áustria tem três faixas horizontais: vermelha, branca e vermelha.", "A Austrália tem fundo azul, a bandeira britânica no canto e estrelas brancas."],
  "bd:jp": ["Bangladesh tem fundo verde e círculo vermelho um pouco à esquerda do meio.", "O Japão tem fundo branco e círculo vermelho bem no centro."],
  "kh:la": ["O Camboja tem o templo branco de Angkor Wat no centro.", "O Laos tem um círculo branco sobre a faixa azul central."],
  "au:nz": ["A Austrália tem estrelas brancas e uma estrela grande abaixo da bandeira britânica.", "A Nova Zelândia tem quatro estrelas vermelhas contornadas de branco."],
  "bh:qa": ["O Barein tem vermelho vivo e cinco pontas brancas.", "O Catar tem fundo bordô e nove pontas brancas."],
  "pk:tm": ["O Paquistão tem uma faixa branca lisa ao lado do crescente e da estrela.", "O Turcomenistão tem uma faixa vermelha com cinco motivos de tapete."]
};

export function flagComparison(target: string, other: string): readonly [string, string] | undefined {
  const forward = COMPARISONS[`${target}:${other}`];
  if (forward) return forward;
  const reverse = COMPARISONS[`${other}:${target}`];
  if (reverse) return [reverse[1], reverse[0]];
}
