import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Project, Session } from "../types";
import type { MeproCard } from "../lib/mepro";
import { taskState, type TaskState } from "../lib/taskState";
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
    automationsOpen={false} onAutomations={noop} boardOpen={false} onBoard={noop} onToggle={noop} onSearch={noop} onSettings={noop}
    cards={cards} trees={trees} onOpenMaestro={noop} stateOf={(x) => states[x.id] ?? taskState({ session: x, steps: [] })} {...more}
  />,
);
const text = (h: string) => h.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const stored = (value: string[]) => vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(value), setItem: noop });

afterEach(() => vi.unstubAllGlobals());

describe("Sidebar", () => {
  it("mostra PDD, história e tarefa, cada um com o número do card", () => {
    const t = text(html([maestro, tela], { states: { [tela.id]: you } }));
    expect(t).toMatch(/Aprovação por nível PDD PI-10 .*Maestro .*PI-11 Configurar os níveis .*Tela de níveis PI-21 2 comentários .*AP/);
    expect(t).toContain("1 tarefa para abrir");
    // História concluída e sem aba não ocupa a lateral.
    expect(t).not.toContain("PI-12");
  });

  it("história que ainda não tem tarefa pede para dividir, em vez de contar a própria história", () => {
    const t = text(html([maestro, tela], { trees: { "PI-10": [...trees["PI-10"], card("PI-13", "PI-10", "Filiais", "todo")] } }));
    expect(t).toMatch(/PI-13 Filiais .*Dividir em tarefas/);
  });

  it("grupo recolhido conta quantas precisam de você", () => {
    stored(["w:PI-10"]);
    const h = html([maestro, tela], { states: { [tela.id]: you } });
    expect(h).not.toContain("Tela de níveis");
    expect(h).toContain('aria-label="1 precisa de você"');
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

  it("mostra o uso do plano e as Configurações no pé", () => {
    const limit = (usedPercentage: number) => ({ usedPercentage, resetsAt: null });
    const usage = { receivedAt: 1, fiveHour: limit(46), sevenDay: limit(92) } as Session["usage"];
    const h = html([s("a", { usage })]);
    expect(text(h)).toMatch(/5 h 46% Sem\. 92%/);
    expect(h).toContain('data-level="high"');
    expect(h).toContain('aria-label="Configurações"');
  });

  it("recolhida, mantém o estado da tarefa e as Configurações", () => {
    const h = html([tela], { railOnly: true, states: { [tela.id]: you } });
    expect(h).toContain("Tela de níveis: 2 comentários a resolver");
    expect(h).toContain('aria-label="Configurações"');
  });
});
