import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Project, Session } from "../types";
import type { MeproCard } from "../lib/mepro";
import { taskState, type TaskState } from "../lib/taskState";
import { EDITION } from "../lib/edition";
import { Sidebar } from "./Sidebar";

const DAY = 86_400_000;
const pdd = { key: "PI-10", kind: "pdd" as const };
const projects = [{ id: "p1", name: "api-pedidos", path: "/api", mono: "AP", color: "#7a7" }, { id: "p2", name: "portal", path: "/portal", mono: "PO", color: "#77a" }] as Project[];
const s = (id: string, more: Partial<Session> = {}): Session => ({ id, projectId: "p1", title: id, status: "idle", branch: null, cwd: "/x", statusAt: Date.now(), ...more });
const card = (key: string, paiKey: string | null, titulo: string, categoria = "in_progress") => ({ key, titulo, paiKey, status: "x", statusCategoria: categoria }) as MeproCard;
const you: TaskState = { situation: "you", tone: "talk", icon: "comments", label: "2 comentários a resolver", brief: "2 comentários" };

const cards = { "PI-10": card("PI-10", null, "Aprovação por nível") };
const trees = { "PI-10": [card("PI-11", "PI-10", "Configurar os níveis"), card("PI-21", "PI-11", "Tela"), card("PI-22", "PI-11", "Cadastro", "todo"), card("PI-12", "PI-10", "Replicar", "done")] };
const tela = s("Tela de níveis", { work: pdd, parent: "PI-11", card: { key: "PI-21", url: "" } });
const maestro = s("m", { kind: "maestro", projectId: "maestro", work: pdd });

const noop = () => {};
type Extra = Partial<React.ComponentProps<typeof Sidebar>> & { states?: Record<string, TaskState> };
const html = (sessions: Session[], { states = {}, ...more }: Extra = {}) => renderToStaticMarkup(
  <Sidebar
    projects={projects} sessions={sessions} selectedId={null} inboxOpen={false} pending={0} onInbox={noop}
    mrsTitle="MRs no GitLab" mrsMark="gitlab" mrsCount={0} mrsOpen={false} onMrs={noop} onSelect={noop} onRename={noop} menuFor={() => []}
    onNewTask={noop} onNewTaskIn={noop} onAddProject={noop} onEditProject={noop} onRevealProject={noop} onRemoveProject={noop}
    automationsOpen={false} onAutomations={noop} boardOpen={false} onBoard={noop} onToggle={noop} onRenameExpand={noop} onSearch={noop}
    cards={cards} trees={trees} onOpenMaestro={noop} stateOf={(x) => states[x.id] ?? taskState({ session: x, steps: [] })} {...more}
  />,
);
const text = (h: string) => h.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const stored = (value: string[]) => vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(value), setItem: noop });

afterEach(() => vi.unstubAllGlobals());

describe("Sidebar", () => {
  it.runIf(EDITION.mepro)("mostra PDD, história e tarefa, cada um com o número do card", () => {
    const t = text(html([maestro, tela], { states: { [tela.id]: you } }));
    expect(t).toMatch(/Aprovação por nível PDD PI-10 .*Maestro Coordenação .*Configurar os níveis PI-11 .*Tela de níveis PI-21 2 comentários .*AP/);
    expect(t).toContain("1 tarefa para abrir");
    // História concluída e sem aba não ocupa a lateral.
    expect(t).not.toContain("PI-12");
  });

  it.runIf(EDITION.mepro)("história que ainda não tem tarefa pede para dividir, em vez de contar a própria história", () => {
    const t = text(html([maestro, tela], { trees: { "PI-10": [...trees["PI-10"], card("PI-13", "PI-10", "Filiais", "todo")] } }));
    expect(t).toMatch(/Filiais PI-13 .*Dividir em tarefas/);
  });

  it.runIf(EDITION.mepro)("grupo recolhido conta quantas precisam de você", () => {
    stored(["w:PI-10"]);
    const h = html([maestro, tela], { states: { [tela.id]: you } });
    expect(h).not.toContain("Tela de níveis");
    expect(text(h)).toContain("PDD PI-10 · 2 sessões 1");
    expect(h).toContain("1 precisa de você");
  });

  it("mantém erros e pedidos no nome acessível com um só indicador", () => {
    stored(["loose", "p:p1"]);
    const error: TaskState = { ...you, tone: "danger", brief: "Falhou" };
    const h = html([s("a"), s("b")], { selectedId: "a", states: { a: you, b: error } });
    expect(h).toContain("2 sessões · Contém a sessão atual · 1 precisa de você · 1 erro");
    expect(h.match(/class="tree-count"/g)).toHaveLength(1);
    expect(text(h)).toContain("2 sessões 2");
    expect(h).toContain("data-error");
    const request: TaskState = { ...you, tone: "attention", icon: "question" };
    expect(html([s("a"), s("b")], { states: { a: request, b: error } })).not.toContain("data-error");
    expect(html([s("b")], { states: { b: error } })).toContain("data-error");
  });

  it("o título vem antes das etiquetas do card, e a dica guarda o nome inteiro", () => {
    const h = html([s("[prefs] [BFF] Alçada por nível")]);
    expect(text(h)).toMatch(/Alçada por nível prefs BFF Sem card/);
    expect(h).toContain('title="[prefs] [BFF] Alçada por nível');
  });

  it("tarefa sem card diz isso e fica fora do PDD", () => {
    expect(text(html([s("Atualizar dependências")]))).toMatch(/Atualizar dependências Sem card Pronta/);
  });

  it("sem card ligado, usa o número que está na branch", () => {
    expect(text(html([s("Ajuste", { branch: "feature/PI-6037" })]))).toMatch(/Ajuste PI-6037 Pronta/);
  });

  it("junta as paradas há dias no fim, recolhidas, menos a que está aberta", () => {
    const old = [s("velha", { status: "paused", statusAt: 1 }), s("antiga", { status: "paused", statusAt: Date.now() - 5 * DAY })];
    const h = html([s("nova"), ...old]);
    expect(text(h)).toContain("2 paradas há dias");
    expect(h).not.toContain("velha");
    const open = html([s("nova"), ...old], { selectedId: "velha" });
    expect(open).toContain("velha");
    expect(text(open)).toContain("1 parada há dias");
    stored(["open:parked"]);
    expect(html([s("nova"), ...old])).toContain("velha");
  });

  it("oferece a visão da edição e localização sem marcar outra linha como atual", () => {
    const h = html([s("uma"), s("duas")], { selectedId: "uma" });
    expect(h).toContain("Localizar sessão atual");
    expect(h).toContain("Recolher grupos");
    expect(h.includes("PDD e bug")).toBe(EDITION.mepro);
    if (!EDITION.mepro) expect(h).toContain("api-pedidos");
    expect(h.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it("reserva o violeta do trilho ao Maestro e mantém a cor de cada projeto", () => {
    const rail = html([maestro, tela], { railOnly: true });
    expect(rail).toContain('--project-color:#c4b5fd">MA<');
    expect(rail).toContain('--project-color:#7a7">AP<');
    expect(html([maestro, tela])).not.toContain("#c4b5fd");
  });

  it("mostra a referência e a branch disponíveis na dica do trilho", () => {
    const rail = (link: string | null) => html([s("Ajuste", { branch: "feature/PI-6037" })], { railOnly: true, reviewLabel: () => link });
    for (const link of ["MR !418", "PR #23"]) {
      expect(rail(link)).toContain("data-tip-content");
      expect(rail(link)).toContain(link);
      expect(rail(link)).toContain("feature/PI-6037");
    }
    expect(rail(null)).not.toContain("MR !");
  });

  it("Buscar abre a busca do app e mostra o atalho, também no trilho", () => {
    expect(text(html([]))).toContain("Buscar Ctrl K");
    expect(html([], { railOnly: true })).toContain('aria-label="Buscar"');
  });

  it("os projetos ficam recolhidos, e abertos trazem as ações", () => {
    expect(html([])).not.toContain("Nova tarefa em portal");
    expect(text(html([]))).toContain("Projetos 2");
    stored(["open:projects"]);
    expect(html([])).toContain("Nova tarefa em portal");
    expect(html([], { projects: [] })).toContain("Adicionar projeto");
  });

  it("deixa as Configurações na barra da janela, inclusive no trilho", () => {
    for (const railOnly of [false, true]) {
      expect(html([tela], { railOnly })).not.toContain('aria-label="Configurações"');
    }
  });

  it("recolhida, mantém o estado da tarefa", () => {
    const h = html([tela], { railOnly: true, states: { [tela.id]: you } });
    expect(h).toContain("Tela de níveis: 2 comentários a resolver");
  });
});
