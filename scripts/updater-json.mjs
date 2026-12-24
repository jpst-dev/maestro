// Monta o latest.json de cada edição (Maestro e ME.Maestro) a partir dos
// arquivos de uma release do GitHub e envia para a mesma release. O
// atualizador do app lê .../releases/latest/download/latest.json (ou
// latest-me.json). Uso no CI (precisa de GH_TOKEN e GITHUB_REPOSITORY):
//   node scripts/updater-json.mjs <tag>              estável: json na própria release (rascunho)
//   node scripts/updater-json.mjs <tag> --beta       beta: publica a release como pre-release e
//                                                    atualiza o canal Beta
//   node scripts/updater-json.mjs <tag> --sync-beta  estável recém-publicada: leva os json dela
//                                                    para o canal Beta, se for mais nova
//
// Canal Beta: release fixa `canal-beta` (pre-release, nunca vira "latest") com
// latest-beta.json e latest-me-beta.json. O app no canal Beta lê esses arquivos
// (src-tauri/src/update.rs, beta_endpoint). Eles apontam sempre para a versão
// mais nova, beta ou estável, então quem testa também recebe a estável.

/** Qual arquivo da release atende cada plataforma do atualizador. */
const PLATFORMS = {
  "windows-x86_64": /_x64-setup\.exe$/,
  "darwin-aarch64": /_aarch64\.app\.tar\.gz$/,
  "darwin-x86_64": /_x64\.app\.tar\.gz$/,
  "linux-x86_64": /_amd64\.AppImage$/,
};

/**
 * @param {{ name: string }[]} assets arquivos da release
 * @param {Record<string, string>} sigs conteúdo de cada .sig, pelo nome do arquivo assinado
 * @param {{ prefix: string, repo: string, tag: string, version: string, notes?: string, date?: string }} o
 */
export function manifest(assets, sigs, o) {
  const platforms = {};
  for (const [platform, re] of Object.entries(PLATFORMS)) {
    const file = assets.find((a) => a.name.startsWith(`${o.prefix}_`) && re.test(a.name) && sigs[a.name]);
    if (!file) continue;
    platforms[platform] = {
      signature: sigs[file.name].trim(),
      url: `https://github.com/${o.repo}/releases/download/${encodeURIComponent(o.tag)}/${encodeURIComponent(file.name)}`,
    };
  }
  return { version: o.version, notes: o.notes ?? "", pub_date: o.date ?? new Date().toISOString(), platforms };
}

/** Edições: prefixo dos arquivos (productName com espaço virando ponto) e nome do json. */
export const EDITIONS = [
  { prefix: "Maestro", file: "latest.json", beta: "latest-beta.json" },
  { prefix: "ME.Maestro", file: "latest-me.json", beta: "latest-me-beta.json" },
];

/** Release fixa do canal Beta. */
export const BETA_TAG = "canal-beta";

/**
 * Compara versões semver (só o que usamos: x.y.z e x.y.z-beta.N).
 * Negativo se a < b, zero se iguais, positivo se a > b. Uma versão sem sufixo
 * é maior que as betas dela (0.5.0 > 0.5.0-beta.3).
 * @param {string} a
 * @param {string} b
 */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = v.replace(/^v/, "").split(/-(.*)/s);
    return { core: core.split(".").map(Number), pre: pre ? pre.split(".") : [] };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.core[i] ?? 0) !== (y.core[i] ?? 0)) return (x.core[i] ?? 0) - (y.core[i] ?? 0);
  if (!x.pre.length || !y.pre.length) return (x.pre.length ? -1 : 0) - (y.pre.length ? -1 : 0);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * A versão da próxima beta: parte da versão do tauri.conf.json (subindo o
 * patch se ela já foi publicada como estável) e soma 1 ao maior beta.N já
 * existente dessa versão.
 * @param {string} base versão do tauri.conf.json
 * @param {string[]} tags tags das releases existentes
 */
export function nextBeta(base, tags) {
  let core = base.replace(/^v/, "").split("-")[0];
  if (tags.includes(`v${core}`)) {
    const [ma, mi, pa] = core.split(".").map(Number);
    core = `${ma}.${mi}.${pa + 1}`;
  }
  const re = new RegExp(`^v${core.replace(/\./g, "\\.")}-beta\\.(\\d+)$`);
  const last = Math.max(0, ...tags.map((t) => Number(re.exec(t)?.[1] ?? 0)));
  return `${core}-beta.${last + 1}`;
}

async function main() {
  const [tag, mode] = process.argv.slice(2);
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN;
  if (!tag || !repo || !token) throw new Error("uso: GH_TOKEN=… GITHUB_REPOSITORY=dono/repo node scripts/updater-json.mjs <tag> [--beta|--sync-beta]");
  const api = (path, init = {}) =>
    fetch(path.startsWith("http") ? path : `https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", ...(init.headers ?? {}) },
    });
  const ok = async (res, what) => {
    if (!res.ok) throw new Error(`${what}: ${res.status} ${await res.text()}`);
    return res;
  };
  /** Troca (ou cria) um arquivo json numa release. */
  const upload = async (release, name, json) => {
    const old = release.assets.find((a) => a.name === name);
    if (old) await api(`/releases/assets/${old.id}`, { method: "DELETE" });
    const url = release.upload_url.replace(/\{.*\}$/, `?name=${name}`);
    await ok(await api(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json, null, 2) }), `falha ao enviar ${name}`);
  };
  const download = async (asset) => (await ok(await api(asset.url, { headers: { accept: "application/octet-stream" } }), `falha ao baixar ${asset.name}`)).text();
  /** Leva o json de uma edição para o canal Beta, só se a versão for mais nova que a de lá. */
  const toBeta = async (ed, json) => {
    let channel = await api(`/releases/tags/${BETA_TAG}`);
    if (channel.status === 404) {
      channel = await ok(
        await api("/releases", {
          method: "POST",
          body: JSON.stringify({
            tag_name: BETA_TAG,
            name: "Canal beta",
            prerelease: true,
            body: "Arquivos que o Maestro lê no canal Beta (Configurações › Suporte). Não instale daqui: as versões ficam nas releases v….",
          }),
        }),
        "falha ao criar o canal beta",
      );
    } else await ok(channel, "falha ao ler o canal beta");
    const release = await channel.json();
    const current = release.assets.find((a) => a.name === ed.beta);
    if (current) {
      const have = JSON.parse(await download(current)).version;
      if (compareVersions(json.version, have) <= 0) {
        console.log(`${ed.beta}: já está na ${have}, mantém`);
        return;
      }
    }
    await upload(release, ed.beta, json);
    console.log(`${ed.beta}: ${json.version}`);
  };

  // A release pode ser rascunho: procura pela tag na lista (rascunho não aparece em /releases/tags).
  const releases = await (await ok(await api("/releases?per_page=50"), "falha ao listar releases")).json();
  const release = releases.find((r) => r.tag_name === tag);
  if (!release) throw new Error(`release ${tag} não encontrada`);

  if (mode === "--sync-beta") {
    for (const ed of EDITIONS) {
      const asset = release.assets.find((a) => a.name === ed.file);
      if (asset) await toBeta(ed, JSON.parse(await download(asset)));
      else console.log(`${ed.file}: não está na ${tag}, pulando`);
    }
    return;
  }

  const sigs = {};
  for (const a of release.assets.filter((a) => a.name.endsWith(".sig"))) sigs[a.name.slice(0, -4)] = await download(a);
  const manifests = [];
  for (const ed of EDITIONS) {
    const json = manifest(release.assets, sigs, { prefix: ed.prefix, repo, tag, version: tag.replace(/^v/, "") });
    if (!Object.keys(json.platforms).length) {
      console.log(`${ed.file}: nenhum arquivo assinado de ${ed.prefix}, pulando`);
      continue;
    }
    manifests.push([ed, json]);
  }

  if (mode === "--beta") {
    if (!manifests.length) throw new Error("nenhum pacote assinado: a beta não foi publicada");
    // Publica antes de apontar o canal: os arquivos de rascunho não baixam.
    await ok(await api(`/releases/${release.id}`, { method: "PATCH", body: JSON.stringify({ draft: false, prerelease: true }) }), "falha ao publicar a beta");
    console.log(`${tag}: publicada como pre-release`);
    for (const [ed, json] of manifests) await toBeta(ed, json);
    return;
  }

  for (const [ed, json] of manifests) {
    await upload(release, ed.file, json);
    console.log(`${ed.file}: ${Object.keys(json.platforms).join(", ")}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
