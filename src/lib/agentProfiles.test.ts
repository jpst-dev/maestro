import { expect, it } from "vitest";
import { sameModes } from "./feedback";
import { readProfiles, resolveProfile, savedLaunch } from "./agentProfiles";
import { launchArgs } from "./model";
import { firstMessage, planTask, withRequest, withTemplate } from "./source";
import { restoreSessions, resumeRequest, toSaved } from "./restore";

const settings = { model: "sonnet", effort: "low", claudeArgs: "", permissionMode: "default", feedbackModes: sameModes("button") };
const profile = { id: "a", name: "Investigar", model: "opus", effort: "high", instructions: "Investigue antes de editar." };

it("oferece sugestões só na ausência da coleção e preserva a lista vazia", () => {
  expect(readProfiles(undefined).map(p => p.name)).toEqual(["Investigar", "Implementar", "Revisar", "Preparar QA"]);
  expect(readProfiles([])).toEqual([]);
  expect(readProfiles(null)).toEqual([]);
});

it("valida IDs, nome, modelo e esforço e descarta propriedades extras", () => {
  const invalid = { ...profile, model: "retirado", effort: "--flag", token: "abc", mode: "auto", feedbackMode: "auto", claudeArgs: "--model haiku" };
  expect(readProfiles([invalid, profile, { ...profile, id: "b", name: "  " }, null]))
    .toEqual([{ ...profile, model: "", effort: "" }]);
});

it("respeita CLI, ajuste manual, perfil e padrão nessa ordem", () => {
  const manual = { model: "haiku" };
  const cli = resolveProfile({ settings: { ...settings, claudeArgs: "--model sonnet --effort=medium" }, profile, manual });
  expect(cli.launch).toMatchObject({ model: "sonnet", effort: "medium", profileName: "Investigar", mode: "default" });
  expect(cli.origins.model).toBe("cli");
  expect(cli.warnings.join(" ")).toContain("--model");
  expect(launchArgs("--model sonnet --effort=medium", settings, cli.launch)).toBe("--permission-mode default --model sonnet --effort=medium");
  expect(resolveProfile({ settings, profile, manual }).launch.model).toBe("haiku");
  expect(resolveProfile({ settings, profile }).launch.model).toBe("opus");
  expect(resolveProfile({ settings, manual }).launch.model).toBe("haiku");
  expect(resolveProfile({ settings }).launch.model).toBe("sonnet");
  expect(resolveProfile({ settings }).instructions).toBe("");
});

it("avisa sobre permissões e push sem conceder acesso pelo perfil", () => {
  const result = resolveProfile({ settings: { ...settings, claudeArgs: "--permission-mode=bypassPermissions", feedbackModes: { ...sameModes("off"), conflict: "auto" as const } }, profile });
  expect(result.launch.mode).toBe("bypassPermissions");
  expect(result.warnings.join(" ")).toMatch(/push/);
  expect(result.warnings.join(" ")).toMatch(/permiss|aprova/i);
  expect(resolveProfile({ settings, profile: { ...profile, mode: "auto" } as typeof profile }).launch.mode).toBe("default");
});

it("insere instruções entre template e pedido uma vez e mantém sessões vazias", () => {
  const source = { kind: "card", key: "PF-1" } as const;
  const plan = withTemplate(planTask("Login", source, ""), "Login", source, { card: "Ler {chave}" });
  const prompt = withRequest(plan.prompt, " Confira o frete ", profile.instructions)!;
  expect(prompt.split("Ler PF-1")).toHaveLength(2);
  expect(prompt.indexOf(profile.instructions)).toBeGreaterThan(prompt.indexOf("Ler PF-1"));
  expect(prompt.indexOf("Confira")).toBeGreaterThan(prompt.indexOf(profile.instructions));
  expect(withRequest(null, "texto", profile.instructions)).toContain(profile.instructions);
  expect(withRequest(null, " ", profile.instructions)).toBeNull();
  expect(withRequest(null, "texto")).toBe("texto");
});

it("texto editado no editor vai como está: as instruções do perfil não entram de novo", () => {
  const source = { kind: "card", key: "PF-1" } as const;
  const plan = withTemplate(planTask("Login", source, ""), "Login", source, { card: "Ler {chave}" });
  const { launch, instructions } = resolveProfile({ settings, profile });
  const suggestion = withRequest(plan.prompt, "Confira o frete", instructions)!;
  const edited = suggestion.replace("Confira o frete", "Confira o frete e o cupom");
  const sent = firstMessage({ ...plan, launch, request: "Confira o frete", profileInstructions: instructions, firstPrompt: edited }).prompt!;
  expect(sent).toBe(edited);
  expect(sent.split(profile.instructions)).toHaveLength(2);
  expect(sent.split("Ler PF-1")).toHaveLength(2);
  // Perfil escolhido e pedido apagado: a sessão abre vazia, com o nome do perfil nas escolhas.
  expect(firstMessage({ ...plan, launch, profileInstructions: instructions, firstPrompt: null }).prompt).toBeNull();
  expect(launch.profileName).toBe("Investigar");
});

it("preserva a escolha após edição e remoção sem repetir instruções ao retomar", () => {
  const profiles = readProfiles([profile]);
  const { launch, instructions } = resolveProfile({ settings, profile: profiles[0] });
  profiles[0].name = "Novo";
  profiles.pop();
  for (const transcript of ["/fake/file", undefined]) {
    const saved = toSaved([{ id: "s", projectId: "p", title: "Bug", status: "idle", cwd: "x", branch: null,
      launch, prompt: withRequest(null, "Teste", instructions), transcript, claudeSession: transcript ? "id" : undefined }]);
    expect(JSON.stringify(saved)).not.toContain(profile.instructions);
    const [restored] = restoreSessions(saved, ["p"]);
    expect(restored.launch).toMatchObject({ profileName: "Investigar", model: "opus" });
    expect(restored.prompt).toBeFalsy();
    expect(resumeRequest(restored)?.sessionId).toBe(transcript ? "id" : undefined);
  }
});

it("o argumento de acesso total é sinalizado sem duplicar o modo no lançamento", () => {
  const extra = "--dangerously-skip-permissions";
  const result = resolveProfile({ settings: { ...settings, claudeArgs: extra }, profile, manual: { mode: "plan" } });
  expect(result.origins.mode).toBe("cli");
  expect(result.warnings.join(" ")).toContain(extra);
  expect(launchArgs(extra, settings, result.launch)).toBe("--model opus --effort high " + extra);
});

it("perfil sem modelo ou esforço herda as configurações sem trocar aprovação ou automação", () => {
  const inherited = resolveProfile({ settings, profile: { ...profile, model: "", effort: "" } });
  expect(inherited.launch).toEqual({ model: "sonnet", effort: "low", mode: "default", profileName: profile.name });
  expect(inherited.origins).toEqual({ model: "settings", effort: "settings", mode: "settings" });
  expect(inherited.warnings).toEqual([]);
});

it("guarda só o modelo e o esforço escolhidos, para o resto seguir as Configurações", () => {
  expect(savedLaunch(resolveProfile({ settings }))).toEqual({ model: null, effort: null, mode: "default" });
  expect(savedLaunch(resolveProfile({ settings: { ...settings, claudeArgs: "--model opus" } })).model).toBeNull();
  expect(savedLaunch(resolveProfile({ settings, profile: { ...profile, effort: "" }, manual: { effort: "max" } })))
    .toEqual({ model: "opus", effort: "max", mode: "default", profileName: "Investigar" });
});
