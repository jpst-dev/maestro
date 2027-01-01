/** O card aberto na página de Cards: o que só é lido ao abrir, em frases. */
import type { ChangeRequest } from "./board";
import type { CanEdit, Mention } from "./cardEdit";
import type { MeproCard } from "./mepro";
import type { CellTone } from "./mrList";

/** `more`: há mais no ME.PRO do que o app leu. */
export type Part<T> = { list: T[]; more: boolean };
export type CardComment = { author: string; at: string; body: string };
export type CardFile = { id: string; name: string; author: string; at: string };
export type LinkedCard = { key: string; title: string; card: MeproCard | null };
export type Dev = { kind: string; project: string; state: string; title: string; url: string; at: string; iid: number | null; place: string | null };
export type Change = { field: string; action: string; from: string; to: string; author: string; at: string };
/** `mepro_card_page`. `null` na parte que o ME.PRO não entregou. */
export type CardPage = {
  card: MeproCard;
  /** Vai de volta em cada edição, para não gravar por cima de outra pessoa. */
  version: number | null;
  /** `null` quando não deu para saber. */
  can: CanEdit | null;
  mentions: Mention[];
  fields: { reporter: string | null; sprint: string | null; team: string | null } | null;
  /** Os mais recentes primeiro. */
  comments: Part<CardComment> | null;
  files: Part<CardFile> | null;
  links: LinkedCard[] | null;
  dev: Part<Dev> | null;
};

export type CardTab = "summary" | "talk" | "history" | "details";
/** O app não lê os comentários nem o histórico do Jira. */
export const cardTabs = (mepro: boolean): CardTab[] => (mepro ? ["summary", "talk", "history", "details"] : ["summary", "details"]);

/** O comentário mais recente de outra pessoa: o ME.PRO não diz qual devolveu o card. Sem saber quem eu sou, nenhum. */
export const returnOf = (list: CardComment[], me: string | null): CardComment | null => (me && list.find((c) => c.author !== me)) || null;

/** O ME.PRO entregou todas as partes. */
export const wholePage = (p: CardPage) => !!(p.fields && p.comments && p.files && p.links && p.dev);

export type DevLine = { id: string; label: string; text: string; tone: CellTone; url?: string; /** O repositório, quando há mais de um MR. */ where?: string };
const MR_STATE: Record<string, [string, CellTone]> = { opened: ["Aberto", "calm"], open: ["Aberto", "calm"], merged: ["Mergeado", "success"], closed: ["Fechado", "calm"] };

/** Onde o código está. `own`: o MR da tarefa daqui, que a tela mostra com o estado que o app já lê. */
export function devLines(dev: Part<Dev> | null, own: ChangeRequest | null, branch: string | null): DevLine[] {
  const all = dev?.list ?? [];
  const mrs = all.filter((d) => d.kind === "mr" && d.iid != null);
  const others = mrs.filter((d) => d.url !== own?.webUrl);
  const name = branch ?? all.find((d) => d.kind === "branch")?.title;
  const lines: DevLine[] = name ? [{ id: "branch", label: "Branch", text: name, tone: "calm" }] : [];
  for (const d of others) {
    const [state, tone] = MR_STATE[d.state] ?? [d.state, "calm"];
    lines.push({ id: d.url || `mr${d.iid}`, label: own ? "Outro MR" : "MR", text: `!${d.iid} ${state}`.trim(), tone, where: own || others.length > 1 ? d.project.split("/").pop() : undefined, url: d.url || undefined });
  }
  const trunk = all.find((d) => d.kind === "deploy" && d.place === "trunk" && d.state === "successful");
  if (trunk) lines.push({ id: "trunk", label: "Trunk", text: "Chegou", tone: "success", url: trunk.url || undefined });
  else if (dev && !dev.more && mrs.some((d) => d.state === "merged")) lines.push({ id: "trunk", label: "Trunk", text: "Ainda não chegou", tone: "calm" });
  return lines;
}

const FIELD: Record<string, (c: Change) => string> = {
  status: (c) => (c.from ? `moveu de ${c.from} para ${c.to}` : `moveu para ${c.to}`),
  assignee: (c) => (c.to ? `passou para ${c.to}` : "tirou o responsável"),
  comment: () => "comentou",
  attachment: (c) => (c.to ? `anexou ${c.to}` : "mudou os anexos"),
  description: () => "editou a descrição",
  summary: () => "mudou o título",
  sprint: (c) => (c.to ? `pôs na sprint ${c.to}` : "tirou da sprint"),
  team: (c) => (c.to ? `mudou o time para ${c.to}` : "tirou o time"),
  vinculo: (c) => (c.to ? `ligou a ${c.to}` : "mudou os cards ligados"),
  story_points: (c) => (c.to ? `mudou os pontos para ${c.to}` : "tirou os pontos"),
  concluded_date: () => "mudou a data de conclusão",
  issue: () => "criou o card",
};

/** O histórico em frases. Cada salvamento da descrição vira um item no ME.PRO: os seguidos contam juntos. */
export function changeLines(list: Change[]): { author: string; text: string; at: string }[] {
  const out: { author: string; text: string; at: string; field: string; times: number }[] = [];
  for (const c of list) {
    const last = out[out.length - 1];
    if (c.field === "description" && last?.field === c.field && last.author === c.author) {
      last.times++;
      last.text = `editou a descrição ${last.times} vezes`;
      continue;
    }
    out.push({ author: c.author, text: FIELD[c.field]?.(c) ?? `mudou ${c.field.replace(/_/g, " ")}`, at: c.at, field: c.field, times: 1 });
  }
  return out.map(({ author, text, at }) => ({ author, text, at }));
}

/** "[Compras] Sprint 2" vira "Sprint 2": o time tem linha própria. */
export const sprintName = (name: string) => name.replace(/^\[[^\]]*\]\s*(?=\S)/, "");

/** A chave de um card no que a pessoa digitou ou colou. */
export const cardKeyIn = (text: string) => text.match(/\b([a-z][a-z0-9]*-\d+)\b/i)?.[1].toUpperCase() ?? null;

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words.length ? [words[0], ...(words.length > 1 ? [words[words.length - 1]] : [])].map((w) => w[0].toUpperCase()).join("") : "?";
}
