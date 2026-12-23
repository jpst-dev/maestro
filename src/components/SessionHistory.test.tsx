import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ArchivedSession } from "../lib/archive";
import type { History, SessionLog } from "../lib/sessionHistory";
import type { Session } from "../types";
import { HistoryDialog, SessionTimeline } from "./SessionHistory";

const NOW = new Date(2026, 11, 17, 15, 0).getTime();
const at = (hour: number, day = 17) => new Date(2026, 11, day, hour, 0).getTime();
const log: SessionLog = {
  projectId: "p", since: at(9, 16), seen: { claude: "finished" },
  events: [
    { seq: 1, at: at(18, 16), type: "ci", origin: "github", number: 57, ci: "failed" },
    { seq: 2, at: at(9), type: "mr", origin: "github", number: 57, state: "merged", gap: true },
    { seq: 3, at: at(10), type: "claude", origin: "claude", state: "finished" },
    { seq: 4, at: at(11), type: "delivery", origin: "app", result: "uncertain" },
  ],
};
const timeline = (props: Partial<Parameters<typeof SessionTimeline>[0]> = {}) => renderToStaticMarkup(<SessionTimeline log={log} now={NOW} {...props} />);

it("mostra o fato, a fonte e a hora observada, do mais novo para o mais antigo", () => {
  const html = timeline();
  const order = ["Envio ao Claude incerto", "Claude terminou", "PR #57 mergeado", "CI do PR #57 falhou"].map((text) => html.indexOf(text));
  expect(order.every((index) => index >= 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  for (const text of ["Maestro", "Claude Code", "GitHub", "11:00", "16/12, 18:00"]) expect(html).toContain(text);
});

it("mostra as lacunas: o que foi visto ao reabrir, desde quando observa e o que a retenção levou", () => {
  expect(timeline()).toContain("Visto ao reabrir o Maestro");
  expect(timeline().match(/Visto ao reabrir/g)).toHaveLength(1);
  expect(timeline()).toContain("Observando desde 16/12, 09:00");
  expect(timeline({ log: { ...log, seen: undefined } })).toContain("Observada a partir de 16/12, 09:00");
  expect(timeline({ log: { ...log, cut: 9 } })).toContain("Fatos mais antigos saíram pela retenção");
});

it("nos Detalhes mostra só os mais novos, sem os textos de apoio", () => {
  const html = timeline({ limit: 2 });
  expect(html).toContain("Claude terminou");
  expect(html).not.toContain("PR #57 mergeado");
  for (const text of ["Observando desde", "Fatos mais antigos", "Visto ao reabrir o Maestro."]) expect(html).not.toContain(text);
  // A marca de reabertura continua, curta.
  expect(timeline({ limit: 3 })).toContain("visto ao reabrir");
});

it("diferencia a sessão ainda não lida da que não teve mudança", () => {
  expect(timeline({ log: undefined })).toContain("ainda não leu esta sessão");
  expect(timeline({ log: { ...log, events: [] } })).toContain("Nada mudou");
});

const history: History = { version: 1, seq: 9, sessions: { aberta: log, arquivada: { ...log, seen: undefined }, solta: { ...log, seen: undefined } } };
const sessions: Session[] = [{ id: "aberta", projectId: "p", title: "Frete em dobro", status: "idle", branch: null, cwd: "x" }];
const archived = [{ id: "arquivada", projectId: "p", projectName: "Loja", title: "Cupom vencido", archivedAt: 1 }] as ArchivedSession[];
const dialog = (props: Partial<Parameters<typeof HistoryDialog>[0]> = {}) => renderToStaticMarkup(
  <HistoryDialog history={history} sessions={sessions} archived={archived} projectName={() => "Loja"} selected="arquivada" now={NOW}
    unsaved={false} onSelect={() => {}} onClear={() => {}} onClose={() => {}} {...props} />,
);

it("o seletor lista abertas, arquivadas e fechadas com o rótulo da sessão disponível", () => {
  const html = dialog();
  for (const text of ["Abertas", "Frete em dobro · Loja", "Arquivadas", "Cupom vencido · Loja", "Fechadas sem arquivar", "Sessão fechada · Loja"]) expect(html).toContain(text);
  expect(html).toMatch(/<option value="arquivada" selected="">/);
  expect(html).toContain("Limpar todo o histórico");
  expect(html).toContain("14 dias");
  expect(html).not.toContain("não está sendo gravado");
});

it("avisa quando o histórico só vale até fechar o app e quando está vazio", () => {
  expect(dialog({ unsaved: true })).toContain("não está sendo gravado");
  const empty = dialog({ history: { version: 1, seq: 9, sessions: {} } });
  expect(empty).toContain("Nenhuma sessão observada ainda");
  expect(empty).toMatch(/<button[^>]*disabled=""[^>]*>Limpar todo o histórico/);
});

it("marca os fatos posteriores à última visita e só eles", () => {
  expect(timeline().match(/data-new/g)).toBeNull();
  expect(timeline({ newAfter: 2 }).match(/data-new="true"/g)).toHaveLength(2);
  expect(timeline({ newAfter: 4 }).match(/data-new/g)).toBeNull();
});
