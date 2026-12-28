import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { callTab } from "../lib/consultationCall";
import { ConsultationBook, tabPlace, type Consultation, type ConsultationPage } from "../lib/consultations";
import type { Session } from "../types";
import { InboxOpinion } from "./OpinionCard";
import { OpinionPanel } from "./OpinionPanel";

const content = {
  question: "<img src=x> **preço**\nE o cupom?", goal: "Conferir o total", roles: ["Avaliar", "Revisar"] as [string, string],
  files: ["src/desconto.ts"], folder: "C:/shop", branch: "feature/shop", model: "sample", effort: "high", seconds: 600,
  rounds: 1, returns: true, current: true, answer: null, gaps: [], cause: null,
};
const request: Consultation = { id: "one", stage: "proposed", from: "Claude", agent: "Codex", tab: null, read: false, tabs: null, left: 272, waiting: false, running: false, reason: null, delivery: null, content };
const done: Consultation = { ...request, id: "two", stage: { closed: "done" }, left: null, content: { ...content, answer: "Texto do agente, não conferido: opinião\n\n## Achados\n- **shop.ts:4**\n  > <img src=x> [go](https://example.org)" } };
const render = (items: Consultation[], extra: Partial<ConsultationPage> = {}, props: { paused?: boolean } = {}) => {
  const page = { requests: items, history: [], used: 3, limit: 10, record: null, ...extra };
  return renderToStaticMarkup(<OpinionPanel book={new ConsultationBook(async () => undefined)} tab="a"
    entry={{ page, readAt: performance.now() }} paused={false} onTerminal={() => {}} tabs={{ title: id => id === "b" ? "Cupom <novo>" : undefined, open: () => {} }} {...props} />);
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

it("takes the question and the answer away while their access is checked again, and keeps the way out", () => {
  const page: ConsultationPage = { requests: [request, done], used: 1, limit: 10, history: [], record: null };
  const html = renderToStaticMarkup(<OpinionPanel tab="a" book={new ConsultationBook(async () => {})}
    entry={{ page, readAt: performance.now(), hidden: true }} paused={false} onTerminal={() => {}} />);
  expect(html).not.toMatch(/Achados|shop\.ts|Parecer disponível/);
  expect(html).toMatch(/opinion-report[\s\S]*Conferindo acesso/);
  expect(html).not.toMatch(/preço|cupom|Conferir o total|desconto\.ts|C:\/shop/);
  // It answers nothing, but a native `disabled` would drop the keyboard focus that may be on it.
  expect(html).toMatch(/<button(?![^>]* disabled)[^>]*aria-disabled="true"[^>]*>Autorizar uma consulta/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Recusar/);
});

it("keeps the known stop control in the inbox too, without a shortcut, while the access is checked", () => {
  const show = (item: Consultation, more: object) => renderToStaticMarkup(<InboxOpinion tab="a" book={new ConsultationBook(async () => {})} item={item}
    entry={{ page: { requests: [item], used: 1, limit: 10, history: [], record: null }, readAt: 0, checking: true, ...more }} paused={false} />);
  const sent: Consultation = { ...request, tab: "b", stage: "running", running: true };
  for (const item of [sent, { ...request, stage: "approved" as const }, { ...request, stage: "approved" as const, waiting: true }]) {
    const html = show(item, {});
    expect(html).toContain("Conferindo acesso à consulta…");
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Parar consulta/);
    expect(html).not.toMatch(/data-act|preço|cupom|Autorizar|Tentar de novo/);
    expect(show(item, { cancelling: "one" })).toMatch(/<button[^>]* disabled=""[^>]*>Parar consulta/);
  }
  expect(show(request, {})).not.toMatch(/<button|preço|cupom/);
});

it("tells a question that is being checked before it goes out from one that the other tab read", () => {
  const taken: Consultation = { ...request, tab: "b", stage: "running", running: true, reading: true };
  const html = render([taken]);
  expect(html).toMatch(/pediu a pergunta[\s\S]*antes de entregar/);
  expect(html).not.toMatch(/leu a pergunta|está respondendo|Atenda a consulta|Ir para a aba/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Parar consulta/);
  expect(render([{ ...taken, reading: false, read: true }])).toMatch(/leu a pergunta/);
});

it("hides a pending question in every state while its access is checked, still names the tab and lets the person stop", () => {
  const states: [Consultation, string][] = [
    [{ ...request, tab: "b", stage: "approved" }, "Parar consulta"], [{ ...request, tab: "b", stage: "approved", waiting: true }, "Parar consulta"],
    [{ ...request, tab: "b", stage: "running", running: true }, "Parar consulta"], [{ ...request, tab: "b", stage: "running", running: true, read: true }, "Parar consulta"],
  ];
  for (const [item, stop] of states) {
    const html = renderToStaticMarkup(<OpinionPanel tab="a" book={new ConsultationBook(async () => {})}
      entry={{ page: { requests: [item], used: 1, limit: 10, history: [], record: null }, readAt: performance.now(), hidden: true }}
      paused={false} onTerminal={() => {}} tabs={{ title: () => "Checkout", open: () => {} }} />);
    expect(html).toContain("Conferindo acesso à consulta…");
    expect(html).toContain("“Checkout”");
    expect(html).not.toMatch(/preço|cupom|Conferir o total|desconto\.ts|C:\/shop/);
    expect(html).toMatch(new RegExp("<button(?![^>]*disabled)[^>]*>" + stop));
    expect(html).not.toMatch(/<button(?![^>]*disabled)[^>]*>(Autorizar|Tentar de novo)/);
  }
});

it("tells that a chosen tab took part in another request, even if it is free again", async () => {
  const offer = { opening: 7, tab: "b", agent: "Codex" as const, busy: false };
  const views = [{ ...request, tabs: [offer] }, { ...request, tabs: [{ ...offer, opening: 9 }] }];
  const book = new ConsultationBook(async () => ({ requests: [views.shift()], used: 1, limit: 10, history: [], record: null }));
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.pick("a", "one", 7);
  await book.refresh("a", true);
  const html = renderToStaticMarkup(<OpinionPanel tab="a" book={book} entry={book.snapshot().get("a")!} paused={false} onTerminal={() => {}} />);
  expect(html).toMatch(/role="alert">A aba escolhida[^<]*outra consulta[^<]*Escolha de novo/);
  expect(html).not.toMatch(/checked=""/);
  expect(html).toMatch(/disabled=""[^>]*>Autorizar uma consulta/);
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

const open: Consultation = { ...request, from: "Codex", agent: "Codex", tab: "b", stage: "approved", waiting: true, content: { ...content, model: "", effort: "" } };

it("offers the open tabs by name, keeps the isolated agent as the first choice and explains the missing ones", () => {
  const html = render([{ ...request, tabs: [{ opening: 7, tab: "b", agent: "Claude", busy: false }, { opening: 9, tab: "c", agent: "Codex", busy: true }] }]);
  expect(html).toMatch(/Quem responde[\s\S]*type="radio"[^>]*checked=""[\s\S]*Novo Codex[\s\S]*Cupom &lt;novo&gt;[\s\S]*Autorizar uma consulta/);
  expect(html.match(/type="radio"/g)).toHaveLength(3);
  expect(html).toMatch(/disabled=""[^>]*>[\s\S]*Aba do Codex[\s\S]*ocupada/i);
  expect(render([{ ...request, tabs: [] }])).toMatch(/Nenhuma outra aba[\s\S]*mensagem/);
  expect(render([request])).toMatch(/esta aba[\s\S]*mensagem/i);
});

it("tells what an open tab knows, may do and needs from the person, and names agents of the same kind correctly", () => {
  const waiting = render([open]);
  expect(waiting).toContain("O Codex pede uma segunda opinião do Codex");
  for (const text of ["Cupom &lt;novo&gt;", "contexto da conversa dela", "editar arquivos", "OpenAI", "Tentar de novo"]) expect(waiting).toContain(text);
  expect(waiting).not.toMatch(/segundo plano|Cópia do projeto|Não edita|type="radio"/);
  const running: Consultation = { ...open, stage: "running", waiting: false, running: true };
  expect(render([running])).toMatch(/Cupom &lt;novo&gt;[\s\S]*Atenda a consulta do Maestro[\s\S]*Ir para a aba[\s\S]*Parar consulta/);
  const reading = render([{ ...running, read: true }]);
  expect(reading).toContain("O Codex está respondendo");
  expect(reading).not.toMatch(/Analisando a cópia|Atenda a consulta/);
});

it("does not call the answer of a tab a checked analysis and says why it ended without one", () => {
  const html = render([{ ...done, tab: "b", read: true }]);
  expect(html).toMatch(/Cupom &lt;novo&gt;/);
  expect(html).toMatch(/não conferiu esta resposta/);
  expect(html).not.toContain("trechos citados na cópia");
  const over: Consultation = { ...open, stage: { closed: "cancelled" }, waiting: false, read: true, reason: "turn" };
  expect(render([over])).toMatch(/terminou o turno sem responder[\s\S]*conta no limite/);
  expect(render([{ ...over, reason: "revoked" }])).toMatch(/Uma das duas abas/);
});

it("distinguishes the end of the origin turn before a click from a silent destination", () => {
  const html = render([{ ...request, stage: "discarded", reason: "originTurn" }]);
  expect(html).toMatch(/turno da aba de origem terminou[\s\S]*nenhuma consulta foi gasta/);
  expect(html).not.toMatch(/outra aba terminou|Autorizar/);
});

it("does not authorize a tab while the automations are paused", () => {
  expect(render([open], {}, { paused: true })).toMatch(/pausadas[\s\S]*disabled=""[^>]*>Tentar de novo/);
  expect(render([{ ...open, tab: null }], {}, { paused: true })).not.toMatch(/disabled=""[^>]*>Tentar de novo/);
});

it("shows where each open tab works and what tells apart the ones with the same name, in every state", () => {
  const places: Record<string, { where: string; mark: string; last: string }> = {
    b: { where: "main · C:/shop", mark: "main", last: "" },
    c: { where: "feature/x · C:/wt/x/shop", mark: "2ª de 2 iguais, pela ordem de abertura", last: "Conferir o frete" },
  };
  const show = (item: Consultation) => renderToStaticMarkup(<OpinionPanel book={new ConsultationBook(async () => undefined)} tab="a"
    entry={{ page: { requests: [item], history: [], used: 3, limit: 10, record: null }, readAt: performance.now() }} paused={false} onTerminal={() => {}}
    tabs={{ title: () => "Checkout", place: id => places[id], open: () => {} }} />);
  const offered = show({ ...request, tabs: [{ opening: 7, tab: "b", agent: "Claude", busy: false }, { opening: 9, tab: "c", agent: "Claude", busy: false }] });
  for (const text of ["“Checkout” (main)", "main · C:/shop", "“Checkout” (2ª de 2 iguais, pela ordem de abertura)", "feature/x · C:/wt/x/shop", "Último pedido: Conferir o frete"])
    expect(offered).toContain(text);
  expect(offered).not.toMatch(/opening|>7<|>9</);
  const running: Consultation = { ...open, stage: "running", waiting: false, running: true };
  for (const item of [running, { ...running, read: true }, { ...done, tab: "b", read: true }]) expect(show(item)).toContain("“Checkout” (main)");
});

it("never gives two of four open tabs in two pairs the same name, in any state", () => {
  const sessions = ["b", "c", "d", "e"].map((id, i) => ({ id, projectId: "p", title: "Checkout", branch: i % 2 ? "feature/x" : "main", cwd: i % 2 ? "C:/wt/x" : "C:/shop" }) as Session);
  const show = (item: Consultation) => renderToStaticMarkup(<OpinionPanel book={new ConsultationBook(async () => undefined)} tab="a"
    entry={{ page: { requests: [item], history: [], used: 3, limit: 10, record: null }, readAt: performance.now() }} paused={false} onTerminal={() => {}}
    tabs={{ title: () => "Checkout", place: id => tabPlace(sessions, id, s => s.title), open: () => {} }} />);
  const names = (item: Consultation) => [...new Set(show(item).match(/“Checkout”( \([^)]*\))?/g))];
  expect(names({ ...request, tabs: sessions.map((s, i) => ({ opening: 7 + i, tab: s.id, agent: "Claude", busy: false })) })).toHaveLength(4);
  const running: Consultation = { ...open, stage: "running", waiting: false, running: true };
  const ended = (stage: Consultation["stage"], reason: Consultation["reason"] = null): Consultation => ({ ...request, stage, reason });
  for (const item of [open, { ...open, waiting: false }, running, { ...running, read: true }, { ...done, read: true },
    ended({ closed: "cancelled" }, "cancelled"), ended({ closed: "interrupted" }, "turn"), ended({ closed: "failed" }), ended("discarded", "expired")]) {
    const found = sessions.map(s => names({ ...item, tab: s.id }));
    for (const name of found) expect(name).toHaveLength(1);
    expect(new Set(found.flat()).size).toBe(4);
  }
});

const claudeTab: Consultation = { ...request, agent: "Claude", tab: "b", stage: "running", running: true, calls: true };

it("tells before the click that Maestro calls a tab of Claude, and that the person calls one of Codex", async () => {
  const view = async (agent: "Claude" | "Codex") => {
    const item: Consultation = { ...request, tabs: [{ opening: 7, tab: "b", agent, busy: false }] };
    const book = new ConsultationBook(async () => ({ requests: [item], used: 1, limit: 10, history: [], record: null }));
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    book.pick("a", "one", 7);
    return renderToStaticMarkup(<OpinionPanel tab="a" book={book} entry={book.snapshot().get("a")!} paused={false} onTerminal={() => {}} tabs={{ title: () => "Checkout", open: () => {} }} />);
  };
  const claude = await view("Claude");
  expect(claude).toMatch(/>Autorizar e chamar a aba</);
  expect(claude).toMatch(/Atenda a consulta do Maestro[\s\S]*pergunta não vai para o terminal[\s\S]*cota/);
  const codex = await view("Codex");
  expect(codex).toMatch(/>Autorizar uma consulta</);
  expect(codex).toMatch(/você envia[\s\S]*Atenda a consulta do Maestro/i);
});

it.each(["event first", "response first", "Enter refused"])("shows the actual Enter outcome across a consultation change: %s", async order => {
  const offer: Consultation = { ...request, tabs: [{ opening: 7, tab: "b", agent: "Claude", busy: false }] };
  const typed: Consultation = { ...claudeTab, call: "typed" };
  const sent: Consultation = { ...claudeTab, call: "sent" };
  const page = (item: Consultation): ConsultationPage => ({ requests: [item], used: 1, limit: 10, history: [], record: null });
  const reads: ((item: Consultation) => void)[] = [];
  let current: Consultation | undefined = offer;
  const book: ConsultationBook = new ConsultationBook(async command => {
    if (command === "consultation_confirm") return { started: true, retry: false, reason: null, cause: null };
    if (command !== "consultation_view") throw new Error(command);
    return current ? page(current) : new Promise<ConsultationPage>(resolve => reads.push(item => resolve(page(item))));
  }, (tab, id, stopped) => callTab(tab, id, {
    same: () => true, asks: () => false, draft: () => false, shown: () => 1,
    text: () => "Atenda a consulta do Maestro. Código 7K3Q9FXDMB4T2W.",
  }, async command => {
    if (command === "consultation_call") {
      current = typed;
      await book.refresh("a", true);
    } else if (command === "consultation_enter") {
      current = undefined;
      if (order === "Enter refused") throw "notReady";
    }
  }, stopped));
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.pick("a", "one", 7);

  const titles: string[] = [];
  const after: Consultation["call"][] = [];
  book.subscribe(() => {
    const entry = book.snapshot().get("a")!;
    const active = entry.page?.requests[0];
    if (active?.running && !entry.sending) after.push(active.call);
    const html = renderToStaticMarkup(<OpinionPanel tab="a" book={book} entry={entry} paused={false}
      onTerminal={() => {}} tabs={{ title: () => "Checkout", open: () => {} }} />);
    const title = html.match(/<h3[^>]*>([^<]+)<\/h3>/)?.[1];
    if (title && title !== titles[titles.length - 1]) titles.push(title);
  });
  vi.useFakeTimers();
  try {
    const click = book.act("a", "one", "confirm");
    await vi.advanceTimersByTimeAsync(200);
    // consultation://changed can invalidate act's read before its response arrives.
    const changed = order === "event first" ? book.refresh("a", true) : undefined;
    reads[0](typed);
    await click;
    const next = changed ?? book.refresh("a", true);
    reads[1](order === "Enter refused" ? typed : sent);
    await next;
  } finally {
    vi.useRealTimers();
  }
  const calling = titles.indexOf("Chamando a outra aba");
  expect(calling).toBeGreaterThanOrEqual(0);
  const refused = order === "Enter refused";
  expect(titles.slice(calling + 1)).toEqual([refused ? "Falta enviar na outra aba" : "Pedido enviado à outra aba"]);
  expect(after).not.toContain(refused ? "sent" : "typed");
});

it("follows the call and only asks for the person when the other tab needs it", () => {
  for (const [call, text] of [["sent", /enviou o pedido na aba “Cupom &lt;novo&gt;”[\s\S]*continuar aqui/], ["heard", /começou a atender/]] as const) {
    const html = render([{ ...claudeTab, call }]);
    expect(html).toMatch(text);
    expect(html).not.toMatch(/data-tone="attention"|btn-attention/);
    expect(html).toMatch(/Ir para a aba[\s\S]*Parar consulta/);
  }
  const typed = render([{ ...claudeTab, call: "typed" }]);
  expect(typed).toMatch(/data-tone="attention"[\s\S]*sem o Enter[\s\S]*btn-attention[^>]*>Ir para a aba/);
  const missed = render([{ ...claudeTab, call: "missed" }]);
  expect(missed).toMatch(/não leu a pergunta[\s\S]*não envia de novo[\s\S]*Ir para a aba[\s\S]*Parar consulta/);
  // The phrase does not count for a click that calls.
  for (const html of [typed, missed]) expect(html).not.toMatch(/envie|Pedir na aba/);
});

it("says in one sentence why it did not write there, and how to go on by hand", () => {
  const show = (why: string, sending?: string) => renderToStaticMarkup(<OpinionPanel tab="a" book={new ConsultationBook(async () => undefined)} paused={false} onTerminal={() => {}}
    entry={{ page: { requests: [claudeTab], used: 1, limit: 10, history: [], record: null }, readAt: performance.now(), uncalled: { id: "one", why }, sending }} tabs={{ title: () => "Checkout", open: () => {} }} />);
  for (const [why, text] of [
    ["away", /terminal[^.]*janela/], ["dialog", /espera uma resposta sua/], ["draft", /texto não enviado/],
    ["unreadable", /caixa de mensagem/], ["tabBusy", /outro pedido/], ["notReady", /não está pronto/], ["anything", /mudou/],
  ] as const) {
    const html = show(why);
    expect(html).toMatch(text);
    expect(html).toMatch(/Nada foi escrito[\s\S]*“Checkout”[\s\S]*envie: Atenda a consulta do Maestro\.[\s\S]*btn-attention[^>]*>Pedir na aba/);
    expect(html).not.toMatch(/Ir para a aba/);
  }
  const calling = show("draft", "one");
  expect(calling).toMatch(/Chamando a aba/);
  expect(calling).not.toMatch(/Nada foi escrito|envie:|Ir para a aba|Pedir na aba/);
  expect(calling).toMatch(/<button(?![^>]*disabled)[^>]*>Parar consulta/);
});

it("asks the person right away only where the phrase counts, even after a reload", () => {
  // Another window or a reload does not know why nothing was written, but knows that the phrase does not count yet.
  expect(render([claudeTab])).toMatch(/Nada foi escrito[\s\S]*Pedir na aba/);
  const byHand = render([{ ...claudeTab, calls: false }]);
  expect(byHand).toMatch(/Vá até a aba[\s\S]*envie: Atenda a consulta do Maestro\.[\s\S]*Ir para a aba/);
  expect(byHand).not.toMatch(/Nada foi escrito|Pedir na aba/);
  const codex = render([{ ...claudeTab, agent: "Codex", calls: false }]);
  expect(codex).toMatch(/ainda não envia mensagens ao Codex[\s\S]*Vá até a aba[\s\S]*Ir para a aba/);
});

it("still offers the stop in the inbox when the request can not be read any more", () => {
  const html = renderToStaticMarkup(<InboxOpinion tab="a" book={new ConsultationBook(async () => {})} paused={false}
    entry={{ problem: true, readAt: 0, stopId: "one" }} />);
  expect(html).toMatch(/Não foi possível conferir[\s\S]*Ler de novo[\s\S]*<button(?![^>]*disabled)[^>]*>Parar consulta/);
});

it("offers no stop for a request whose cancellation was confirmed", () => {
  const running: Consultation = { ...request, tab: "b", stage: "running", running: true };
  const page: ConsultationPage = { requests: [running], used: 1, limit: 10, history: [], record: null };
  for (const entry of [{ page }, { stopId: "one", problem: true }]) for (const ended of [undefined, "one", "other"]) {
    const html = renderToStaticMarkup(<OpinionPanel tab="a" book={new ConsultationBook(async () => {})}
      entry={{ ...entry, readAt: performance.now(), ended }} paused={false} onTerminal={() => {}} />);
    expect(/<button(?![^>]*disabled)[^>]*>Parar consulta/.test(html), ["page" in entry, ended].join(" ")).toBe(ended !== "one");
  }
});

it("shows only the selected sides, base, exclusions and version on the card and earlier result", () => {
  const review = { kind: "staged" as const, key: "key", base: "abc123def", files: {
    "before/src/desconto.ts": "const total = 30;", "after/src/desconto.ts": "const total = 36;",
  }, omitted: ["out.ts — conflito"], fits: true, quotable: true };
  const html = render([{ ...request, content: { ...content, review } }]);
  for (const text of ["Preparado para commit", "Alteração local", "abc123def", "feature/shop", "C:/shop",
    "total = 36", "total = 30", "out.ts", "conflito", "binários", "renomeações", "remoções", "trechos"])
    expect(html).toContain(text);
  expect(html).not.toMatch(/Cópia do projeto|Pode ler outros arquivos/);
  const old = render([{ ...done, content: { ...done.content!, review, current: false } }]);
  expect(old).toMatch(/versão anterior/);
  expect(old).toContain("Preparado para commit");
  expect(old).not.toContain("<select");
});

it("offers two versions, tells new files apart and what the opinion left out", () => {
  const review = { kind: "staged" as const, key: "key", base: "abc123def", files: {
    "before/a.ts": "const total = 30;", "after/a.ts": "const total = 36;", "after/b.ts": "const added = 36;",
  }, omitted: ["out.ts — conflito"], fits: true, quotable: true };
  const html = render([{ ...request, content: { ...content, review } }]);
  expect(html.match(/<option/g)).toHaveLength(3);
  expect(html).toMatch(/b\.ts<\/bdi> · arquivo novo/);
  expect(html).not.toMatch(/a\.ts<\/bdi> · arquivo novo/);
  expect(render([{ ...done, content: { ...done.content!, review } }])).toContain("1 arquivo citado ficou fora desta revisão");
});

it("explains why an open tab cannot take a large version", () => {
  const review = { kind: "local" as const, key: "key", base: "abc", files: { "after/a.ts": "x" }, omitted: [], fits: false, quotable: true };
  const tabs = [{ opening: 7, tab: "b", agent: "Claude" as const, busy: false }];
  const html = render([{ ...request, tabs, content: { ...content, review } }]);
  expect(html).toMatch(/grande demais para uma aba aberta/);
  expect(html).toMatch(/<input[^>]*type="radio"[^>]*disabled/);
});

it("explains before the click why the isolated agent cannot review only tiny files", () => {
  const review = { kind: "local" as const, key: "key", base: "abc", files: { "after/a.ts": "x = 1;" }, omitted: [], fits: true, quotable: false };
  const html = render([{ ...request, tabs: [], content: { ...content, review } }]);
  expect(html).toMatch(/curtos demais/);
  expect(html).toMatch(/<input[^>]*type="radio"[^>]*disabled/);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Autorizar uma consulta/);
});

it("keeps a private timeline through failure and never mistakes transport for an assessment", () => {
  const first = { number: 1, question: "Total?", answer: "Na linha after/total.ts:1", delivery: "returned" as const,
    assessment: { decision: "rounding" as const, conclusion: "Cálculo correto <img>", citation: "after/total.ts:1" },
    ended: true, reason: null, cause: null, gaps: [] };
  const second = { ...first, number: 2, question: "Arredondamento?", answer: null, assessment: null, delivery: null, cause: "exit" as const };
  const failed: Consultation = { ...done, stage: { closed: "failed" }, agent: "Claude", tab: "b", round: 2,
    content: { ...done.content!, rounds: 2, timeline: [first, second] } };
  const html = render([failed]);
  for (const text of ["Rodada 1", "Total?", "Cálculo correto &lt;img&gt;", "after/total.ts:1", "Rodada 2", "Arredondamento?", "terminou com erro", "Cupom &lt;novo&gt;"])
    expect(html).toContain(text);
  expect(html).not.toContain("<img");
  const waiting = render([{ ...done, pending: true, content: { ...done.content!, timeline: [{ ...first, assessment: null }] } }]);
  expect(waiting).toMatch(/Avaliação pendente/);
  expect(waiting).toContain("Parar consulta");
});
