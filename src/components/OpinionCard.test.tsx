import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ConsultationBook, type Consultation, type ConsultationPage } from "../lib/consultations";
import { OpinionPanel } from "./OpinionPanel";

const content = {
  question: "<img src=x> **preço**\nE o cupom?", goal: "Conferir o total", roles: ["Avaliar", "Revisar"] as [string, string],
  files: ["src/desconto.ts"], folder: "C:/shop", branch: "feature/shop", model: "sample", effort: "high", seconds: 600,
  rounds: 1, returns: true, current: true, answer: null, gaps: [], cause: null,
};
const request: Consultation = { id: "one", stage: "proposed", agent: "Codex", left: 272, waiting: false, running: false, reason: null, delivery: null, content };
const done: Consultation = { ...request, id: "two", stage: { closed: "done" }, left: null, content: { ...content, answer: "Texto do agente, não conferido: opinião\n\n## Achados\n- **shop.ts:4**\n  > <img src=x> [go](https://example.org)" } };
const render = (items: Consultation[], extra: Partial<ConsultationPage> = {}) => {
  const page = { requests: items, history: [], used: 3, limit: 10, record: null, ...extra };
  return renderToStaticMarkup(<OpinionPanel book={new ConsultationBook(async () => undefined)} tab="a"
    entry={{ page, readAt: performance.now() }} paused={false} onTerminal={() => {}} />);
};

it("shows the complete literal terms, destination and automatic return warning before the one-use action", () => {
  const html = render([request]);
  for (const text of ["&lt;img src=x&gt; **preço**", "E o cupom?", "Conferir o total", "C:/shop", "feature/shop", "src/desconto.ts", "sample", "OpenAI", "4:32", "3 de 10", ".env", "sem commit", "tokens", "Recusar"])
    expect(html).toContain(text);
  expect(html).toMatch(/sem pedir.*[\s\S]*Autorizar uma consulta/);
  expect(html).not.toMatch(/<img|autofocus|data-act=/i);
  expect(render([{ ...request, agent: "Claude" }])).toContain("Anthropic");
  expect(render([{ ...request, content: { ...content, model: "", effort: "" } }])).toContain("modelo e esforço padrão");
  expect(html).toContain("outros arquivos");
});

it("distinguishes checking, waiting and stopping and never acts on a hidden request", () => {
  const checking: Consultation = { ...request, stage: "approved" };
  expect(render([checking])).not.toMatch(/Tentar de novo|Autorizar uma consulta/);
  expect(render([{ ...checking, waiting: true }])).toMatch(/Tentar de novo[\s\S]*Desistir/);
  expect(render([done, { ...request, stage: "running", running: true }])).toContain("Parar consulta");
  expect(render([{ ...request, content: null }])).not.toMatch(/preço|Autorizar uma consulta/);
  expect(render([{ ...request, stage: "discarded", content: { ...content, cause: "login" } }])).toMatch(/login[\s\S]*terminal/i);
});

it("keeps the opinion inert, distinguishes proof of termination and never assumes delivery", () => {
  const html = render([{ ...done, running: true, delivery: "uncertain" }]);
  expect(html).toMatch(/fim do processo não foi comprovado/i);
  expect(html).toMatch(/entrega incerta/i);
  expect(html).not.toMatch(/<img|<a |Parar consulta|Devolvido|só para você/i);
  expect(html).toContain("trechos");
  expect(render([{ ...done, delivery: "returned" }])).toContain("Devolvido");
  expect(render([done])).toMatch(/repasse.*confirmação/i);
  expect(render([{ ...done, delivery: { kept: "paused" } }])).toMatch(/pausadas/);
  expect(render([{ ...done, delivery: { kept: "partial" }, content: { ...done.content!, gaps: ["Faltou o trecho"], current: false } }]))
    .toMatch(/Parcial[\s\S]*Faltou o trecho[\s\S]*versão anterior/);
  expect(render([{ ...done, content: { ...content, answer: "Resposta conceitual, sem leitura do projeto." } }])).not.toContain("encontrou os trechos");
});

it("keeps quoted code literal and distinguishes failures after reservation", () => {
  const quote = "## literal **code** [text](https://example.org)";
  const html = render([{ ...done, content: { ...content, answer: "> " + quote } }]);
  expect(html).toContain(quote);
  expect(render([{ ...done, stage: { closed: "failed" }, content: { ...content, cause: "exit" } }])).toContain("conta no limite");
});

it("keeps only the known stop control during revalidation", () => {
  const page: ConsultationPage = { requests: [{ ...request, stage: "running", running: true }], used: 1, limit: 10, history: [], record: null };
  const html = renderToStaticMarkup(<OpinionPanel tab="a" book={new ConsultationBook(async () => {})}
    entry={{ page, readAt: 0, checking: true }} paused={false} onTerminal={() => {}} />);
  expect(html).toContain("Parar consulta");
  expect(html).not.toMatch(/preço|cupom|Autorizar/);
});

it("never recovers a newer file or treats a historical interruption as a live request", () => {
  expect(render([request], { used: null, record: "storage" })).toContain("Recuperar registro");
  const future = render([request], { used: null, record: "newer" });
  expect(future).toMatch(/atualize/i);
  expect(future).not.toContain("Recuperar registro");
  const history = render([], { history: [{ id: "one", tab: "a", round: 1, at: 1800000000, day: 20261225, ended: false, state: "interrupted" }] });
  expect(history).toMatch(/Interrompida[\s\S]*fim do processo não foi comprovado/);
  expect(history).not.toMatch(/Parar consulta|Autorizar uma consulta|preço/);
});
