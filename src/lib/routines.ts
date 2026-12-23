import type { ReportResult } from "./teamReport";

export type Facts = Record<string, number>;
export type Brief = { lines: { source: string; text: string }[]; omitted: number };
export const exampleDrafts = [
  { name:"Pauta da daily", text:"Monte uma pauta curta para a daily. Comece pelas decisões que o time precisa tomar e termine com uma pergunta sobre o próximo passo." },
  { name:"Riscos", text:"Sugira pontos de atenção para a entrega. Diferencie impedimentos confirmados de riscos que ainda precisamos verificar." },
  { name:"Perguntas", text:"Escreva perguntas abertas para o time combinar próximos passos e identificar onde uma pessoa pode ajudar outra." },
];

// Os exemplos mostram o formato local. Instruções livres só são interpretadas após a confirmação.
export function previewRoutine(text: string) {
  const lines = [
    ["Qual entrega precisa de uma decisão hoje?", "O que podemos destravar em conjunto?", "Qual é o próximo passo para validar as mudanças?"],
    ["Há dependências externas que podem afetar a entrega?", "Que alternativa reduz o impacto do impedimento?", "O que ainda precisa ser testado?"],
    ["Onde o time pode trabalhar em dupla?", "Quem pode ajudar a remover o impedimento?", "O que ajudaria a concluir a validação?"],
  ];
  const sample = lines[Math.max(0, exampleDrafts.findIndex(d => d.text === text))];
  return ["Desenvolvimento", "Impedimentos confirmados", "QA"].map((source, i) =>
    ({ source, count:[4, 1, 2][i], text:sample[i] }));
}

export function routineFacts(report: ReportResult, personal: boolean) {
  const facts: Facts = { "Itens de trabalho":report.work.length };
  for (const row of report.work) facts[row.stage] = (facts[row.stage] ?? 0) + 1;
  if (personal) {
    if (report.noTeam.length) facts["Sem time"] = report.noTeam.length;
    if (report.noSprint.length) facts["Em andamento sem sprint"] = report.noSprint.length;
  } else if (report.blocked.length) facts["Impedimentos confirmados"] = report.blocked.length;
  return facts;
}

export function verifiedFacts(report: ReportResult, personal: boolean, receipt?: Facts) {
  if (!receipt || report.sprintMisses.length || !report.work.length) return null;
  const facts = routineFacts(report, personal);
  return Object.keys(receipt).length === Object.keys(facts).length &&
    Object.entries(facts).every(([key, value]) => receipt[key] === value) ? facts : null;
}

export function sourceKeys(report: ReportResult, source: string) {
  const items = source === "Itens de trabalho" ? report.work :
    source === "Impedimentos confirmados" ? report.blocked :
    source === "Sem time" ? report.noTeam :
    source === "Em andamento sem sprint" ? report.noSprint : report.work.filter(item => item.stage === source);
  return items.map(item => item.key);
}
