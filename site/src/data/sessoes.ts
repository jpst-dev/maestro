// Sessões fictícias da lista ao vivo ("Você só olha para o que ficou laranja").
// As cores são as de PROJECT_COLORS do app (src/lib/projects.ts).
export type Estado = "work" | "att" | "done";

export interface Sessao {
  sigla: string;
  cor: string;
  titulo: string;
  estado: Estado;
  msg: string;
}

export const sessoes: Sessao[] = [
  { sigla: "LW", cor: "#8FA8FF", titulo: "LOJA-142 Desconto do cliente no total", estado: "att", msg: "Quer rodar git commit" },
  { sigla: "AP", cor: "#F29B6B", titulo: "PAG-57 Webhook de estorno", estado: "work", msg: "Escrevendo testes" },
  { sigla: "AM", cor: "#5FD3A0", titulo: "APP-64 Modo escuro nas telas de conta", estado: "work", msg: "Editando ThemeProvider.tsx" },
  { sigla: "LW", cor: "#8FA8FF", titulo: "LOJA-138 Checkout em uma página", estado: "done", msg: "Terminou · PR #87 aberto" },
  { sigla: "DS", cor: "#C9A2FF", titulo: "DS-31 Tokens de espaçamento", estado: "work", msg: "Rodando npm test" },
  { sigla: "AP", cor: "#F29B6B", titulo: "PAG-51 Retentativa de cobrança", estado: "att", msg: "Pergunta: qual limite de tentativas?" },
];

export const trabalhando = ["Lendo o código", "Editando arquivos", "Rodando os testes", "Escrevendo testes", "Revisando a diferença"];
export const pedidos = ["Quer rodar npm install", "Pergunta: manter a API antiga?", "Quer rodar git push", "Pergunta: qual nome para a branch?"];
