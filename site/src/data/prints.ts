// Todas as imagens do site ficam aqui. Para trocar uma imagem:
//   1. ponha o arquivo novo em src/assets/prints/ (PNG, JPG ou WebP, de preferência 2x: 2880 px de largura);
//   2. mude o import abaixo (ou sobrescreva o arquivo com o mesmo nome);
//   3. ajuste o `alt` se o que a imagem mostra mudou.
// O Astro gera as versões WebP em vários tamanhos no build; não precisa otimizar à mão.
// Os prints atuais saíram de `OUT_DIR=site/src/assets/prints node scripts/screenshots.mjs`
// (modo ?vitrine, dados fictícios). Nunca use prints com dados da empresa.
import type { ImageMetadata } from "astro";
import chat from "../assets/prints/01-chat.png";
import terminal from "../assets/prints/02-terminal.png";
import quadro from "../assets/prints/03-quadro.png";
import novaTarefa from "../assets/prints/04-nova-tarefa.png";
import codigo from "../assets/prints/05-codigo.png";

export interface Print {
  src: ImageMetadata;
  alt: string;
}

/** Print grande da abertura, inclinado ao lado do título. */
export const hero: Print = {
  src: quadro,
  alt: "Quadro do Maestro com sessões em raias: trabalhando, precisa de você, em revisão e pronto para merge",
};

/** Passos da seção "Da issue ao merge", na ordem em que aparecem ao rolar. */
export const passos: (Print & { rotulo: string; titulo: string; texto: string })[] = [
  {
    rotulo: "Nova tarefa",
    titulo: "Comece por uma issue",
    texto: "GitHub, GitLab, Jira ou só um texto. Escolha modelo, esforço e modo de permissão só desta tarefa.",
    src: novaTarefa,
    alt: "Diálogo de nova tarefa preenchido a partir de uma issue",
  },
  {
    rotulo: "Terminal",
    titulo: "O Claude Code de verdade",
    texto: "Cada sessão é um terminal real rodando o CLI. Login, MCPs e CLAUDE.md funcionam como sempre.",
    src: terminal,
    alt: "Terminal com o Claude Code trabalhando numa tarefa",
  },
  {
    rotulo: "Chat",
    titulo: "Ou a mesma conversa em chat",
    texto: "Markdown, ferramentas resumidas, lista de tarefas e cartões para aprovar comandos. O Claude continua rodando por baixo.",
    src: chat,
    alt: "Conversa em formato de chat com um pedido de aprovação",
  },
  {
    rotulo: "Código",
    titulo: "Diferenças ao lado da conversa",
    texto: "Árvore do projeto, alterações desde o último commit e um editor que recarrega quando o Claude muda o arquivo.",
    src: codigo,
    alt: "Editor mostrando a diferença feita pelo Claude num arquivo",
  },
  {
    rotulo: "Quadro",
    titulo: "E o quadro até o merge",
    texto: "Trabalhando, precisa de você, em revisão, pronto para merge e mergeado. Aprove um comando direto no cartão.",
    src: quadro,
    alt: "Quadro com as sessões em raias",
  },
];
