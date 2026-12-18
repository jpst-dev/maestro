// A vitrine com dados fictícios é compartilhada com o README.
import board from "../assets/prints/03-quadro.png";
import chat from "../assets/prints/01-chat.png";
import task from "../assets/prints/04-nova-tarefa.png";
import files from "../assets/prints/05-codigo.png";
import terminal from "../assets/prints/02-terminal.png";

export const views = [
  {
    label: "Quadro", src: board, icon: "M3 4h18v16H3z M9 4v16 M15 4v16",
    alt: "Oito sessões em quatro projetos. Na coluna Precisa de você, uma autorização, uma conclusão e uma falha de CI.",
    caption: "Confira tarefas em andamento, pedidos de aprovação e revisões de PRs e MRs.",
  },
  {
    label: "Chat", src: chat, icon: "M4 4h16v13H9l-5 4z M8 9h8 M8 13h5",
    alt: "O Claude aguarda permissão antes de criar um commit na tarefa de desconto.",
    caption: "Leia o comando e decida se quer permitir, recusar ou responder pelo terminal.",
  },
  {
    label: "Nova tarefa", src: task, icon: "M12 5H4v15h15v-8 M10 14l1-4 8-8 3 3-8 8z",
    alt: "Uma issue de exportação de faturas, com pedido editável e destino em uma nova worktree.",
    caption: "Comece com uma issue ou um pedido. Escolha o perfil, as permissões e onde trabalhar.",
  },
  {
    label: "Arquivos", src: files, icon: "M3 6h7l2 2h9v12H3z M8 13h8 M8 16h5",
    alt: "O editor destaca as linhas removidas e adicionadas na regra de desconto do pedido.",
    caption: "Compare as mudanças ao lado da conversa e confira os arquivos antes do commit.",
  },
  {
    label: "Terminal", src: terminal, icon: "M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4",
    alt: "O Claude Code executa testes de checkout no terminal da sessão da loja.",
    caption: "Alterne entre o Chat e o terminal da mesma sessão sem reiniciar o Claude Code.",
  },
];
