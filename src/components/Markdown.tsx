import { memo, useMemo } from "react";
import { renderMarkdown } from "../lib/markdown";

/** Texto do agente, já formatado. O mesmo na Conversa e em Precisa de você. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  // Botão "copiar" dos blocos de código (o HTML vem pronto do renderMarkdown).
  const onClick = (e: React.MouseEvent) => {
    const btn = (e.target as HTMLElement).closest(".chat-code-copy");
    const code = btn?.closest(".chat-code")?.querySelector("code")?.textContent;
    if (!btn || code == null) return;
    void navigator.clipboard.writeText(code).catch(() => {});
    btn.textContent = "Copiado";
    setTimeout(() => (btn.textContent = "Copiar"), 1200);
  };
  return <div className="chat-md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
});
