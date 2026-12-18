# Site do Maestro

[Página pública](https://jpst-dev.github.io/maestro/) · [Projeto](../README.md) · [Workflow do GitHub Pages](../.github/workflows/site.yml)

A página apresenta o Maestro com capturas reais da interface usando dados fictícios. A demonstração de aprovação roda no navegador, sem chamar o Claude ou o Git. A orientação para o time da ME fica no [guia de avaliação no GitHub](../docs/AVALIACAO.md).

## Rodar localmente

Com Node.js 22 ou superior e npm, partindo da raiz do projeto, execute

```powershell
npm --prefix site ci
npm --prefix site run dev
```

Abra [localhost:4321/maestro/](http://localhost:4321/maestro/). Para testar a seleção de instaladores e conferir a versão estática, use

```powershell
npm --prefix site test
npm --prefix site run build
npm --prefix site run preview
```

O build consulta a última release publicada e só oferece links para instaladores do Maestro encontrados nessa versão. Sem resposta da API, o visitante pode abrir a página da release. Os testes usam uma lista fictícia de arquivos de ambas as edições.

## Manutenção

| O que atualizar | Arquivo |
| --- | --- |
| Texto, navegação, metadados e chamada à API | [index.astro](src/pages/index.astro) |
| Capturas, ícones, legendas e textos alternativos | [prints.ts](src/data/prints.ts) |
| Formatos de instalador reconhecidos | [downloads.mjs](src/data/downloads.mjs) e [testes](test/downloads.mjs) |
| Galeria, ampliação e simulação | [site.ts](src/scripts/site.ts) |
| Estilos | [site.css](src/styles/site.css) |

Os arquivos WOFF2 locais vêm do conjunto latino de `@fontsource/geist-sans` usado pelo aplicativo. Mantenha a [licença da Geist](public/fonts/Geist-LICENSE.txt) ao atualizá-los.

## Renovar as capturas do site e do README

Os dois usam a mesma [pasta de imagens](src/assets/prints/). Na raiz do projeto, rode `npm run dev` para servir a vitrine. Em outro terminal, com Playwright ou Playwright Core e Chromium disponíveis, execute

```powershell
node scripts/screenshots.mjs
```

Para renovar apenas o Quadro, use `node scripts/screenshots.mjs 03-quadro`. Se o Chromium estiver fora do local padrão do Playwright, indique o executável em `$env:CHROMIUM_PATH`. Use `$env:OUT_DIR` para testar em outro diretório. O script usa `?vitrine&central` e gera PNGs em escala 2×. Confira se os nomes, caminhos e comandos são fictícios antes de publicar.

O Astro gera as variantes WebP e a miniatura de compartilhamento durante o build. Verifique as cinco capturas, a ampliação por teclado e o acesso aos downloads em celular e desktop. O workflow valida o build no PR e publica após alterações em `site/` na branch `main` ou uma nova release.
