/**
 * Navegador do painel da direita: endereço digitado vira URL, e os servidores
 * locais que aparecem no terminal da sessão viram atalhos.
 */

/** "localhost:5173", "5173" ou "exemplo.com" viram uma URL que o iframe abre. */
export function normalizeUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^\d{2,5}$/.test(text)) return `http://localhost:${text}/`;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(text)) return `https://${text}`;
  return null;
}

/** Endereço local (o servidor de desenvolvimento): abre embutido sem problema. */
export const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(url);

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}(?:\/[^\s'"`<>)\]]*)?/gi;

/** URLs locais (com porta) na saída do terminal; 0.0.0.0 vira localhost. */
export function findLocalUrls(output: string): string[] {
  const found = output.replace(ANSI, "").match(LOCAL_URL) ?? [];
  return [...new Set(found.map((u) => u.replace("0.0.0.0", "localhost").replace(/[.,;:]+$/, "")))];
}
