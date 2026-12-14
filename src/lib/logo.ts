import { EDITION } from "./edition";
import logoPersonal from "../../src-tauri/icons/32x32.png";
import logoMe from "../../src-tauri/icons-me/32x32.png";

/** Logo da edição em uso: na lateral, na aba e no cabeçalho do maestro do PDD. */
export const LOGO = EDITION.id === "me" ? logoMe : logoPersonal;
