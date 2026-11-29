# Bandeiras — 193 da ONU (Lakebed)

App em Lakebed para aprender aos poucos as **193 bandeiras dos Estados-membros da ONU**, construído a partir dos dados curados de [`bdcdo/bandeiras`](https://github.com/bdcdo/bandeiras) com motor simplificado, login por conta Google e ordem pedagógica revisada.

## O que mudou em relação ao `bandeiras`

- **Uma ordem única das 193** (`shared/codes.ts`): sem etapas para a pessoa escolher, o estudo segue uma fila só. Cada etapa mistura os cinco continentes. A trilha começa pelas bandeiras mais reconhecíveis ou com desenhos singulares. Até duas vagas do próximo bloco de apresentações podem ir para países ainda inéditos que a pessoa já citou em respostas erradas. Os grupos `STAGES` continuam só como marcação interna da ordem.
- **Motor** (`shared/cards.ts` e `shared/srs.ts`): FSRS-6, com os 21 pesos públicos e intervalo em dias inteiros para 90% de retenção. Não há otimizador. Um erro que nomeia outra bandeira manda a perguntada para o reteste de 10 minutos; se a nomeada já tem carta e é par indiscernível ou da mesma família visual, só o vencimento dela é antecipado, sem mexer na estabilidade nem contar lapso. A ordem de apresentação continua pedagógica. Distratores inteligentes (fáceis na introdução, família visual e vizinhos na revisão), normalização de rótulos e aliases, pares indiscerníveis (`Romênia` e `Chade`) e o feedback lado a lado com o traço distintivo curado continuam.
- **Multi-usuário com Lakebed** (`server/index.ts`): cada pessoa pode começar imediatamente como visitante e entrar com Google para sincronizar entre dispositivos; o hook `auth.onGuestUpgrade` mescla automaticamente o progresso de visitante com a conta existente.
- **Atlas** (`client/`): busca, filtros por status e comparação das 38 famílias visuais, com treino dedicado por família. Quem já conhece uma bandeira nova só digita o nome e ela é marcada como conhecida, sem teste separado.

## Dados e tamanho do deploy

O artefato de deploy do Lakebed tem limite de 1 MiB, e o servidor embute o texto de cada arquivo que importa. Por isso:

- O servidor importa só os módulos pequenos: `shared/codes.ts` (códigos, etapas, famílias visuais) e `shared/cards.ts` (cartões e FSRS). `catalog.ts`, `hooks.ts` e `srs.ts` ficam só no cliente.
- Os textos curados (nomes, aliases, famílias, dicas, nomes antigos, grupos de parecidas) ficam em `data/catalog.json` e `data/hooks.json`. O bundle leva a versão comprimida em `shared/catalog-pack.ts`. Depois de editar `data/`, rode `node scripts/pack-catalog.mjs`; um teste falha se o pacote ficar desatualizado.

## Rodar localmente e publicar

```sh
node --test tests/*.test.mjs
npx lakebed dev
npx lakebed deploy
```
