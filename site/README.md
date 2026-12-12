# Site do Maestro

Página de apresentação do Maestro, feita com [Astro](https://astro.build) e publicada no GitHub Pages
em <https://jpst-dev.github.io/maestro/> pelo workflow `.github/workflows/site.yml`.

```bash
cd site
npm install
npm run dev      # http://localhost:4321/maestro/
npm run build    # gera dist/
npm run preview  # serve o dist/ como no Pages
```

## Onde mexer

| O quê | Onde |
| --- | --- |
| Textos da página | `src/pages/index.astro` |
| Imagens (prints) e o texto alternativo de cada uma | `src/data/prints.ts` + arquivos em `src/assets/prints/` |
| Sessões da lista ao vivo ("Você só olha para o que ficou laranja") | `src/data/sessoes.ts` |
| Visual (cores, tamanhos, animações) | `src/styles/site.css` |
| Comportamento (linhas animadas, lista ao vivo, rolagem) | `src/scripts/site.ts` |

## Trocar as imagens

Todas as imagens passam por `src/data/prints.ts`: o print da abertura (`hero`) e um por passo da
seção "Da issue ao merge" (`passos`).

1. Ponha a imagem nova em `src/assets/prints/`. PNG, JPG ou WebP; de preferência em 2x
   (2880 × 1800 para a janela inteira do app). Proporções diferentes funcionam, mas na seção
   de rolagem a imagem é recortada a partir do canto de cima à esquerda.
2. Sobrescreva o arquivo com o mesmo nome, ou aponte o `import` para o arquivo novo.
3. Se o que a imagem mostra mudou, atualize o `alt`.

Não precisa otimizar nada: no build o Astro gera versões WebP em 800, 1400 e 2000 px de largura
e o navegador baixa só a que cabe na tela.

Para gerar prints novos do app com dados fictícios (modo `?vitrine` da prévia), na raiz do repo:

```bash
npm run dev    # em outro terminal
OUT_DIR=site/src/assets/prints node scripts/screenshots.mjs
```

Nunca use prints com projetos, nomes ou URLs reais da empresa: o site é público.

## Domínio próprio

Troque `site` em `astro.config.mjs` pelo domínio, apague a linha `base` e configure o domínio em
Settings › Pages do repositório.
