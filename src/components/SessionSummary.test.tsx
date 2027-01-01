import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Session } from "../types";
import type { MeproCard } from "../lib/mepro";
import { SummaryCard } from "./SummaryCard";

const session = { branch: "feature/PI-6034", card: { key: "PI-6034", url: "https://example.test/card" } } as Session;
const card = { key: "PI-6034", titulo: "[meweb] [Backend] FRS por nível", status: "Em andamento", responsavelNome: "Lívia", descricao: "Usar a matriz." } as MeproCard;
const render = (stage: "qa" | "development" | "review", value = card) =>
  renderToStaticMarkup(<SummaryCard session={session} card={value} where={null} stage={stage} projectName="meweb" />);

it("opens the available card in development and keeps key, title and status during review", () => {
  const html = render("development");
  expect(html).toContain("Lívia");
  expect(html).toContain("Usar a matriz.");
  expect(html).not.toContain("[meweb]");
  const review = render("review");
  for (const text of ["PI-6034", "FRS por nível", "Backend", "Em andamento"]) expect(review).toContain(text);
  expect(review).toContain('aria-expanded="false"');
  expect(render("qa")).toContain("Retorno do QA");
  expect(render("development", { ...card, key: "PI-5" })).not.toContain("Lívia");
  expect(render("development", { ...card, descricao: null })).not.toContain("Usar a matriz.");
});

it("distinguishes unconfirmed status, reopening and a Jira link", () => {
  const old = { ...card, status: "Return QA" };
  const stale = renderToStaticMarkup(<SummaryCard session={session} card={old} where={null} stage="development" stale />);
  expect(stale).toContain("Status não confirmado");
  expect(stale).not.toContain("Return QA");
  const reopened = renderToStaticMarkup(<SummaryCard session={session} card={card} where={null} stage="development" reopened />);
  expect(reopened).toContain("Card reaberto");
  expect(reopened).not.toContain("Retorno do QA");
  const jira = { ...session, card: { ...session.card!, tracker: "jira" as const } };
  expect(renderToStaticMarkup(<SummaryCard session={jira} card={card} where={null} stage="development" />)).toBe("");
});

it("shows the last card comment only inside a confirmed QA return", () => {
  const said = { author: "Paula Nunes", at: "2026-12-30T10:00:00Z", body: "Falhou com vírgula" };
  const show = (stage: "qa" | "development", over = {}) => renderToStaticMarkup(
    <SummaryCard session={session} card={card} where={null} stage={stage} returnControls={<i>controles</i>} said={said} onCard={() => {}} {...over} />);
  const html = show("qa");
  for (const text of ["Retorno do QA", "Último comentário no card", "Paula Nunes", "Falhou com vírgula", "Ver retorno no card", "controles"]) expect(html).toContain(text);
  expect(html).toContain("PN");
  expect(html).not.toContain("…");
  // O ME.PRO entregou só o começo.
  expect(show("qa", { said: { ...said, body: "a".repeat(160) } })).toContain("a…");
  const quiet = show("qa", { said: null });
  expect(quiet).not.toContain("Último comentário");
  for (const text of ["Retorno do QA", "Ver retorno no card", "controles"]) expect(quiet).toContain(text);
  for (const text of ["Último comentário", "Ver retorno"]) expect(show("development")).not.toContain(text);
});
