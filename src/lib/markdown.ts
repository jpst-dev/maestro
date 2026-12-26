import { Marked, type Tokens } from "marked";

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Markdown das mensagens do chat. HTML cru do texto vira texto (nunca é
 * interpretado) e só links http(s) viram link; o clique abre no navegador.
 */
const md = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag) {
      return escape(text);
    },
    link({ href, tokens }: Tokens.Link) {
      const label = this.parser.parseInline(tokens);
      if (!/^https?:\/\//i.test(href)) return label;
      return `<a href="${escape(href)}" data-external="1">${label}</a>`;
    },
    image({ href, text }: Tokens.Image) {
      return /^https?:\/\//i.test(href) ? `<a href="${escape(href)}" data-external="1">${escape(text || href)}</a>` : escape(text);
    },
    code({ text, lang }: Tokens.Code) {
      const head = `<div class="chat-code-head"><span class="chat-code-lang">${escape(lang ?? "")}</span><button type="button" class="chat-code-copy">Copiar</button></div>`;
      return `<div class="chat-code">${head}<pre><code>${escape(text)}</code></pre></div>`;
    },
  },
});

export function renderMarkdown(text: string): string {
  return md.parse(text, { async: false }) as string;
}

// The report already has headings and quotes from Rust. Even a cited line of code can
// contain a link or HTML. Keep them inert, including automatic links and images.
const opinion = new Marked({
  gfm: false,
  renderer: {
    blockquote: ({ text }) => "<blockquote><pre>" + escape(text) + "</pre></blockquote>",
    html: ({ text }) => escape(text),
    link: ({ text }) => escape(text),
    image: ({ text }) => escape(text),
  },
});

export function renderOpinion(text: string): string {
  return opinion.parse(text, { async: false }) as string;
}
