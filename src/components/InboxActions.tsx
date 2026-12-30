import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const InboxFooter = createContext<HTMLElement | null>(null);

/** Outside Inbox (Chat and the Opinion tab), actions stay in the card. */
export function InboxActions({ children }: { children: ReactNode }) {
  const host = useContext(InboxFooter);
  return host ? createPortal(children, host) : children;
}
