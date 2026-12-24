import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import { applyFeedbackAction, canResumeWith, commentsTail, decideFeedback, feedbackFor, feedbacksFor, recordFeedback, modeOf, nextAuto, readModes, sameModes } from "./feedback";
import { cardStatus, ciKey, crOf, threadNotice, type Build, type ChangeRequest, type ReviewThread } from "./board";
import { resumeLabel } from "../components/FeedbackControls";

const tab: Session = { id: "a", projectId: "p", cwd: "x", title: "A", status: "finished", branch: "fix" };

const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "github",
  number: 52,
  title: "t",
  state: "open",
  draft: false,
  webUrl: "u",
  targetBranch: "main",
  headSha: "abc",
  conflict: false,
  blocker: null,
  review: "pending",
  approvedBy: [],
  comments: 0,
  ci: "none",
  ...over,
});

describe("feedbackFor", () => {
  it("nada a pedir sem PR aberto ou com PR em dia", () => {
    expect(feedbackFor(null)).toBeNull();
    expect(feedbackFor(cr())).toBeNull();
    expect(feedbackFor(cr({ state: "merged", ci: "failed" }))).toBeNull();
  });
  it("CI falhou vem antes de mudanças e conflito", () => {
    const fb = feedbackFor(cr({ ci: "failed", review: "changes", conflict: true }))!;
    expect(fb.kind).toBe("ci");
    expect(fb.key).toBe("ci:52:abc");
    expect(fb.message).toContain("PR #52");
    expect(fb.message).toContain("gh run view --log-failed");
    expect(fb.message).not.toContain("\n");
  });
  it("mudanças pedidas e conflito, com comandos do GitLab", () => {
    expect(feedbackFor(cr({ provider: "gitlab", review: "changes" }))!.message).toContain("glab mr view --comments");
    const c = feedbackFor(cr({ conflict: true, targetBranch: "develop" }))!;
    expect(c.kind).toBe("conflict");
    expect(c.message).toContain("origin/develop");
  });
  it("push novo gera aviso novo", () => {
    expect(feedbackFor(cr({ ci: "failed", headSha: "def" }))!.key).not.toBe(feedbackFor(cr({ ci: "failed" }))!.key);
  });
});

describe("feedbacksFor", () => {
  it("traz cada pedido com a própria chave, na ordem do aviso", () => {
    const open = cr({ ci: "failed", review: "changes", conflict: true });
    const all = feedbacksFor(open, [], { key: "PF-1", status: "Return QA", category: "in_progress", returns: 1, back: "qa" });
    expect(all.map((f) => f.kind)).toEqual(["mepro", "ci", "changes", "conflict"]);
    expect(new Set(all.map((f) => f.key)).size).toBe(4);
    expect(feedbackFor(open)).toEqual(feedbacksFor(open)[0]);
    expect(feedbacksFor(null)).toEqual([]);
  });
});

describe("correções de CI por revisão", () => {
  const headSha = "b".repeat(40);
  const open = cr({ headSha });
  const old: Build = {
    provider: "teamcity", config: "test", name: "Test", id: "1", number: "1",
    ci: "failed", webUrl: "u", revision: "a".repeat(40), statusText: "Falha antiga",
  };
  const current: Build = { ...old, provider: "jenkins", name: "Lint", id: "2", revision: headSha, statusText: "Erro atual" };

  it("após o push B, só a falha de A não dispara correção", () => {
    const fb = feedbackFor(open, [old]);
    expect(decideFeedback(tab, fb, "auto", 0).action).toBe("blocked");
    expect(fb).toBeNull();
    expect(ciKey(open, [old])).toBeNull();
  });

  it("não pede correção sem PR aberto e revisão confirmada", () => {
    for (const change of [null, crOf({ error: "GitHub" }), cr({ state: "closed", ci: "failed", headSha }), cr({ state: "merged", headSha })]) {
      expect(feedbackFor(change, [current])).toBeNull();
      expect(ciKey(change, [current])).toBeNull();
    }
    expect(feedbackFor(open, [{ ...current, revision: null }])).toBeNull();
    expect(feedbackFor(cr(), [{ ...current, revision: "abc" }])).toBeNull();
  });

  it("inclui na chave e no pedido apenas os jobs com falha confirmada", () => {
    const fb = feedbackFor(open, [old, current])!;
    expect(fb.key).toBe(`ci:52:${headSha}:b=jenkins#2`);
    expect(fb.message).toContain("Erro atual");
    expect(fb.message).not.toContain("Falha antiga");
    const native = feedbackFor({ ...open, ci: "failed" }, [old])!;
    expect(native.key).toBe(`ci:52:${headSha}`);
    expect(native.message).toContain("PR #52");
    expect(native.message).not.toContain("Falha antiga");
  });

  it("o botão diz o pedido que sai, com push só quando a mensagem pede push", () => {
    const pushes = (m: string) => m.includes("faça push");
    const cases: [ReturnType<typeof feedbackFor>, string][] = [
      [feedbackFor(cr({ headSha, ci: "failed", review: "changes", conflict: true }), [current]), "Pedir correção do CI e push"],
      [feedbackFor(open, [current]), "Pedir correção do build e push"],
      [feedbackFor(cr({ review: "changes" })), "Pedir ajustes da revisão e push"],
      [feedbackFor(cr({ conflict: true })), "Pedir resolução do conflito e push"],
      [feedbackFor(cr({ ci: "failed" }), [], { key: "PF-1", status: "Return QA", category: "in_progress", returns: 1, back: "qa" }), "Analisar retorno do QA"],
      [feedbackFor(null, [], { key: "PF-1", status: "To Do", category: "todo", returns: 1, back: "reopened" }), "Analisar card reaberto"],
    ];
    for (const [fb, action] of cases) {
      expect(fb!.action).toBe(action);
      expect(pushes(fb!.message)).toBe(action.endsWith("e push"));
    }
  });

  it("a ordem dos resultados não muda a chave", () => {
    const teamcity = { ...old, revision: headSha };
    expect(ciKey(open, [teamcity, current])).toBe(`ci:52:${headSha}:b=jenkins#2,teamcity#1`);
    expect(ciKey(open, [current, teamcity])).toBe(`ci:52:${headSha}:b=jenkins#2,teamcity#1`);
  });
});

describe("decideFeedback", () => {
  const a = feedbackFor(cr({ ci: "failed", headSha: "a" }))!;
  const b = feedbackFor(cr({ review: "changes", headSha: "b" }))!;
  const c = feedbackFor(cr({ conflict: true, headSha: "c" }))!;

  it("distingue envio automático, clique e ausência de pedido", () => {
    expect(decideFeedback(tab, a, "auto", 0)).toEqual({ action: "auto", reason: "ready" });
    expect(decideFeedback(tab, a, "button", 0)).toEqual({ action: "manual", reason: "button" });
    expect(decideFeedback(tab, a, "off", 0)).toEqual({ action: "blocked", reason: "off" });
    expect(decideFeedback(tab, null, "auto", 0)).toEqual({ action: "blocked", reason: "missing" });
  });

  it("um modo desconhecido no arquivo salvo não autoriza envio automático", () => {
    expect(readModes({ ci: "unknown" }, "auto").ci).toBe("button");
  });

  it("bloqueia até o clique se o terminal estiver ocupado, reservado ou sem confirmação", () => {
    for (const status of ["idle", "working", "input", "error", "exited", "paused"] as const) {
      expect(decideFeedback({ ...tab, status }, a, "auto", 0)).toEqual({ action: "blocked", reason: "busy" });
    }
    expect(decideFeedback({ ...tab, pendingFeedback: b.key }, a, "button", 0)).toEqual({ action: "blocked", reason: "pending" });
    const uncertain: Session = { ...tab, deliveryIssue: "uncertain" };
    expect(decideFeedback(uncertain, a, "button", 0)).toEqual({ action: "blocked", reason: "uncertain" });
    const reviewed = applyFeedbackAction(uncertain, "reviewed");
    expect(reviewed.deliveryIssue).toBeUndefined();
    expect(decideFeedback(reviewed, a, "auto", 0)).toEqual({ action: "manual", reason: "paused" });
    expect(decideFeedback(applyFeedbackAction(reviewed, "resume"), a, "auto", 0).action).toBe("auto");
  });

  it("após falha de preparo, permite clique e só registra o aviso entregue", () => {
    const failed: Session = { ...tab, deliveryIssue: "failed" };
    expect(decideFeedback(failed, a, "auto", 0)).toEqual({ action: "manual", reason: "failed" });
    const sent = recordFeedback({ ...failed, pendingFeedback: a.key }, a.key, false, 1);
    expect(sent.feedback).toEqual({ key: a.key, at: 1 });
    expect(sent.pendingFeedback).toBeUndefined();
    expect(sent.deliveryIssue).toBeUndefined();
    expect(decideFeedback(sent, a, "auto", 2).reason).toBe("duplicate");
    expect(decideFeedback(sent, b, "auto", 2).action).toBe("auto");
  });

  it("aguarda 60 segundos desde a correção automática, mesmo com um clique no intervalo", () => {
    const first = recordFeedback(tab, a.key, true, 0);
    const clicked = recordFeedback(first, c.key, false, 50_000);
    expect(decideFeedback(clicked, b, "auto", 59_000)).toEqual({ action: "manual", reason: "cooldown" });
    expect(decideFeedback(clicked, b, "auto", 60_000)).toEqual({ action: "auto", reason: "ready" });
  });

  it("soma CI, review e conflito entre commits, sem repetir A após B", () => {
    const first = recordFeedback(tab, a.key, true, 0);
    const second = recordFeedback(first, b.key, true, 60_000);
    expect(decideFeedback(second, c, "auto", 120_000)).toEqual({ action: "manual", reason: "limit" });
    expect(decideFeedback(second, a, "auto", 120_000)).toEqual({ action: "manual", reason: "duplicate" });
    const clicked = recordFeedback(second, c.key, false, 120_000);
    expect(clicked.automation).toMatchObject({ count: 2, lastAt: 60_000, keys: [a.key, b.key, c.key] });
    expect(decideFeedback(clicked, feedbackFor(cr({ ci: "failed", headSha: "d" })), "auto", 180_000).reason).toBe("limit");
  });

  it("pausar e retomar mantém o contador, reiniciar preserva a pausa, as chaves e o intervalo", () => {
    const first = recordFeedback(tab, a.key, true, 0);
    const paused = applyFeedbackAction(recordFeedback(first, b.key, true, 60_000), "pause");
    expect(decideFeedback(applyFeedbackAction(paused, "resume"), c, "auto", 120_000).reason).toBe("limit");
    const reset = applyFeedbackAction(paused, "reset");
    expect(decideFeedback(reset, c, "auto", 120_000).reason).toBe("paused");
    const resumed = applyFeedbackAction(reset, "resume");
    expect(decideFeedback(resumed, a, "auto", 120_000).reason).toBe("duplicate");
    expect(decideFeedback(resumed, c, "auto", 119_000).reason).toBe("cooldown");
    expect(decideFeedback(resumed, c, "auto", 120_000).action).toBe("auto");
  });

  it("o QA respeita pausa e deduplicação, sem usar o limite nem o intervalo", () => {
    const qa = feedbackFor(null, [], { key: "PF-1", status: "Return QA", category: null, returns: 1, back: "qa" })!;
    const first = recordFeedback(tab, a.key, true, 0);
    const second = recordFeedback(first, b.key, true, 60_000);
    expect(decideFeedback(first, qa, "auto", 1).action).toBe("auto");
    expect(decideFeedback(second, qa, "auto", 60_001).action).toBe("auto");
    expect(decideFeedback(applyFeedbackAction(second, "pause"), qa, "auto", 60_001).reason).toBe("paused");
    const sent = recordFeedback(second, qa.key, true, 60_001);
    expect(sent.automation).toMatchObject({ count: 2, lastAt: 60_000 });
    expect(decideFeedback(sent, qa, "auto", 60_002).reason).toBe("duplicate");
  });
});

describe("volta do card do ME.PRO", () => {
  const back = { key: "PF-1", status: "Return QA", category: "in_progress", returns: 2, back: "qa" as const };

  it("vem antes do MR mergeado e pede o plano antes de mexer", () => {
    const fb = feedbackFor(cr({ state: "merged" }), [], back)!;
    expect(fb).toMatchObject({ kind: "mepro", key: "mepro:PF-1:2", label: "Voltou do QA" });
    expect(fb.message).toContain("O card PF-1 voltou do QA (Return QA)");
    expect(fb.message).toContain("Não mude o status do card");
    expect(feedbackFor(null, [], { ...back, back: "reopened", status: "Tarefas pendentes" })!.message).toContain("foi reaberto (agora em Tarefas pendentes)");
    expect(feedbackFor(null, [], { ...back, back: null })).toBeNull();
  });

  it("no quadro, vai para Precisa de você e, com o aviso mandado, para Trabalhando", () => {
    expect(cardStatus({ status: "finished", mepro: back }, cr({ state: "merged" }))).toEqual({ lane: "action", label: "Voltou do QA", tone: "attention" });
    expect(cardStatus({ status: "working", mepro: back, feedback: { key: "mepro:PF-1:2", at: 1 } }, null)).toEqual({ lane: "working", label: "Tratando o retorno", tone: "working" });
    expect(cardStatus({ status: "finished", mepro: { ...back, back: null } }, cr({ state: "merged" })).lane).toBe("merged");
  });
});

const thread = (over: Partial<ReviewThread> = {}): ReviewThread => ({
  id: "d1", author: "Marina", path: "src/Frs/FrsService.cs", line: 142, body: "Trate o nulo", replies: 0, lastNote: 7, webUrl: "u#note_7", ...over,
});

describe("comentários abertos do MR", () => {
  const mr = (over: Partial<ChangeRequest> = {}) => cr({ provider: "gitlab", number: 418, blocker: "discussions", ...over });

  it("viram pedido com quem, onde e sem quebra de linha", () => {
    const fb = feedbackFor(mr({ threads: [thread(), thread({ id: "d2", author: "Rafael", path: null, line: null, lastNote: 9 })] }))!;
    expect(fb.kind).toBe("comments");
    expect(fb.key).toBe("comments:418:9");
    expect(fb.label).toBe("2 comentários a resolver");
    expect(fb.action).toBe("Pedir ajustes e push");
    expect(fb.message).toContain("MR !418");
    expect(fb.message).toContain("Marina em FrsService.cs:142; Rafael");
    expect(commentsTail(false)).toBe("Não responda nem resolva os fios no GitLab.");
    expect(commentsTail(true)).toContain("mr_reply");
    expect(fb.message).not.toContain("\n");
  });

  it("comentário novo muda a chave; push não", () => {
    const one = feedbackFor(mr({ threads: [thread()] }))!.key;
    expect(feedbackFor(mr({ headSha: "outro", threads: [thread()] }))!.key).toBe(one);
    expect(feedbackFor(mr({ threads: [thread({ lastNote: 12, replies: 1 })] }))!.key).not.toBe(one);
  });

  it("CI falhando ainda vem antes; os comentários vêm antes das mudanças pedidas", () => {
    expect(feedbackFor(mr({ ci: "failed", threads: [thread()] }))!.kind).toBe("ci");
    expect(feedbackFor(mr({ review: "changes", threads: [thread()] }))!.kind).toBe("comments");
    expect(feedbackFor(mr({ review: "changes", threads: [] }))!.kind).toBe("changes");
  });

  it("no quadro: Precisa de você com o número; todos respondidos esperam o revisor", () => {
    expect(cardStatus(tab, mr({ threads: [thread()] }))).toEqual({ lane: "action", label: "1 comentário a resolver", tone: "attention" });
    expect(cardStatus(tab, mr({ threads: [] })).lane).toBe("review");
    expect(cardStatus({ ...tab, status: "idle" }, mr({ threads: [] })).label).toBe("Revisor precisa resolver");
    // Sem leitura dos fios (versão antiga ou falha): como antes.
    expect(cardStatus(tab, mr()).label).toBe("Discussões abertas");
    const fixing = { ...tab, status: "working" as const, feedback: { key: "comments:418:7", at: 1 } };
    expect(cardStatus(fixing, mr({ threads: [thread()] }))).toEqual({ lane: "working", label: "Ajustando comentários", tone: "working" });
  });

  it("aba pausada com conversa retoma já com o pedido", () => {
    const paused: Session = { ...tab, status: "paused", claudeSession: "c1" };
    expect(canResumeWith(paused)).toBe(true);
    expect(canResumeWith({ ...paused, claudeSession: null })).toBe(false);
    expect(canResumeWith({ ...paused, followup: { key: "k", text: "t" } })).toBe(false);
    expect(canResumeWith(tab)).toBe(false);
    expect(decideFeedback(paused, { key: "comments:418:7" }, "auto", 0).action).toBe("blocked");
    expect(resumeLabel("Pedir ajustes e push")).toBe("Retomar e pedir ajustes");
    expect(resumeLabel("Analisar retorno do QA")).toBe("Retomar e analisar retorno do QA");
  });

  it("notificação só para comentário novo, uma vez, e não na primeira leitura", () => {
    const seen = new Map<string, string | null>();
    const s = { id: "a", title: "PI-6034" };
    expect(threadNotice(seen, s, mr({ threads: [thread()] }), false, "meweb")).toBeNull();
    expect(threadNotice(seen, s, mr({ threads: [thread()] }), false, "meweb")).toBeNull();
    const note = threadNotice(seen, s, mr({ threads: [thread(), thread({ id: "d2", author: "Rafael", path: null, lastNote: 20 })] }), false, "meweb");
    expect(note).toEqual({ title: "meweb · PI-6034", body: "2 comentários a resolver no MR !418: Rafael" });
    expect(threadNotice(seen, s, mr({ threads: [thread({ lastNote: 30 })] }), true)).toBeNull();
    expect(threadNotice(seen, s, mr({ threads: [] }), false)).toBeNull();
  });
});

describe("um modo para cada assunto", () => {
  const both = feedbacksFor(cr({ ci: "failed", review: "changes", conflict: true, headSha: "a" }), [], { key: "PI-1", category: "x", status: "QA", returns: 1, back: "qa" });

  it("cada pedido segue o modo do assunto dele", () => {
    const modes = { comments: "auto", ci: "off", conflict: "button", qa: "auto" } as const;
    expect(both.map((fb) => [fb.kind, modeOf(modes, fb)])).toEqual([["mepro", "auto"], ["ci", "off"], ["changes", "auto"], ["conflict", "button"]]);
  });

  it("sem pedido na tela, vale o modo mais ativo", () => {
    expect(modeOf({ ...sameModes("off"), qa: "auto" }, null)).toBe("auto");
    expect(modeOf({ ...sameModes("off"), qa: "button" }, null)).toBe("button");
    expect(modeOf(sameModes("off"), null)).toBe("off");
  });

  it("o assunto que espera o clique não segura o que está no automático", () => {
    expect(nextAuto(both, { ...sameModes("button"), conflict: "auto" })?.kind).toBe("conflict");
    expect(nextAuto(both, sameModes("auto"))?.kind).toBe("mepro");
    expect(nextAuto(both, sameModes("button"))).toBeNull();
  });
});
