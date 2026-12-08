// Monta o latest.json de cada edição (Maestro e ME.Maestro) a partir dos
// arquivos de uma release do GitHub e envia para a mesma release. O
// atualizador do app lê .../releases/latest/download/latest.json (ou
// latest-me.json). Uso no CI: node scripts/updater-json.mjs <tag>
// (precisa de GH_TOKEN e GITHUB_REPOSITORY).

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
  { prefix: "Maestro", file: "latest.json" },
  { prefix: "ME.Maestro", file: "latest-me.json" },
];

async function main() {
  const tag = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN;
  if (!tag || !repo || !token) throw new Error("uso: GH_TOKEN=… GITHUB_REPOSITORY=dono/repo node scripts/updater-json.mjs <tag>");
  const api = (path, init = {}) =>
    fetch(path.startsWith("http") ? path : `https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", ...(init.headers ?? {}) },
    });
  // A release ainda é rascunho: procura pela tag na lista (rascunho não aparece em /releases/tags).
  const releases = await (await api("/releases?per_page=30")).json();
  const release = releases.find((r) => r.tag_name === tag);
  if (!release) throw new Error(`release ${tag} não encontrada`);
  const sigs = {};
  for (const a of release.assets.filter((a) => a.name.endsWith(".sig"))) {
    const res = await api(a.url, { headers: { accept: "application/octet-stream" } });
    sigs[a.name.slice(0, -4)] = await res.text();
  }
  for (const ed of EDITIONS) {
    const json = manifest(release.assets, sigs, { prefix: ed.prefix, repo, tag, version: tag.replace(/^v/, "") });
    if (!Object.keys(json.platforms).length) {
      console.log(`${ed.file}: nenhum arquivo assinado de ${ed.prefix}, pulando`);
      continue;
    }
    const old = release.assets.find((a) => a.name === ed.file);
    if (old) await api(`/releases/assets/${old.id}`, { method: "DELETE" });
    const upload = release.upload_url.replace(/\{.*\}$/, `?name=${ed.file}`);
    const res = await api(upload, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json, null, 2) });
    if (!res.ok) throw new Error(`falha ao enviar ${ed.file}: ${res.status} ${await res.text()}`);
    console.log(`${ed.file}: ${Object.keys(json.platforms).join(", ")}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
