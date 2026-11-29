# Bandeiras — 193 da ONU (Lakebed)

App em Lakebed para aprender aos poucos as **193 bandeiras dos Estados-membros da ONU**, construído a partir dos dados curados de [`bdcdo/bandeiras`](https://github.com/bdcdo/bandeiras) com motor simplificado, login por conta Google e ordem pedagógica revisada.

## O que mudou em relação ao `bandeiras`

- **Uma ordem única das 193** (`shared/catalog.ts`): sem etapas para a pessoa escolher, o estudo segue uma fila só. Cada etapa mistura os cinco continentes. A trilha começa pelas bandeiras mais reconhecíveis ou com desenhos singulares. Até duas vagas do próximo bloco de apresentações podem ir para países ainda inéditos que a pessoa já citou em respostas erradas. Os grupos `STAGES` continuam no catálogo só como marcação interna da ordem.
- **Motor simplificado** (`shared/srs.ts`): mantém o núcleo do modelo de memória com crescimento geométrico (`1 → 2,2 → 4,8 → 10,6 → ...` dias), distratores inteligentes (fáceis na introdução, família visual / vizinhos na revisão), normalização de rótulos + aliases, pares indiscerníveis (`Romênia` e `Chade`) e feedback lado a lado com o `tracoDistintivo` curado — sem o peso de 52 parâmetros, DAG de encompassing ou normas de latência.
- **Multi-usuário com Lakebed** (`server/index.ts`): cada pessoa pode começar imediatamente como visitante e entrar com Google para sincronizar entre dispositivos; o hook `auth.onGuestUpgrade` mescla automaticamente o progresso de visitante com a conta existente.
- **Atlas** (`client/`): busca, filtros por status e comparação das 38 famílias visuais, com treino dedicado por família. Quem já conhece uma bandeira nova só digita o nome e ela é marcada como conhecida, sem teste separado.

## Rodar localmente e publicar

```sh
node --test tests/*.test.mjs
npx lakebed dev
npx lakebed deploy
```
