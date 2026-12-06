/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Edição do build: "me" (ME.Maestro) ou vazio (Maestro). Ver src/lib/edition.ts. */
  readonly VITE_EDITION?: string;
}
