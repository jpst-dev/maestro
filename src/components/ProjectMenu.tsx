import { isMac } from "../lib/shortcuts";
import { ActionMenu } from "./ActionMenu";
import { EditIcon, FolderIcon, TrashIcon } from "./Icons";

type Props = {
  name: string;
  sessions: number;
  onEdit: () => void;
  onReveal: () => void;
  onRemove: () => void;
};

/** Menu "…" do projeto na barra lateral. */
export function ProjectMenu({ name, sessions, onEdit, onReveal, onRemove }: Props) {
  return (
    <ActionMenu
      label={`Opções de ${name}`}
      tip="Opções do projeto"
      items={[
        { icon: <EditIcon />, label: "Configurações do projeto", onClick: onEdit },
        { icon: <FolderIcon />, label: `Abrir a pasta no ${isMac ? "Finder" : "Explorer"}`, onClick: onReveal },
        "separator",
        {
          icon: <TrashIcon />,
          label: "Remover projeto",
          danger: true,
          onClick: onRemove,
          disabled: sessions > 0,
          note: sessions > 0 ? "Feche as sessões dele antes" : undefined,
          confirm: { label: "Confirmar remoção", note: "A pasta não é apagada" },
        },
      ]}
    />
  );
}
