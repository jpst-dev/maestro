import { THEMES, type Theme } from "../lib/theme";
import { CheckIcon } from "./Icons";
import "../styles/settings-themes.css";

function BoardSample({ theme }: { theme: Theme }) {
  return (
    <span className="board-sample" data-theme={theme} aria-hidden="true">
      <span className="sample-sidebar"><i /><i /><i /><i /><i /></span>
      <span className="sample-center">
        <i />
        <span className="sample-frame">
          <span className="sample-tools"><i /><i /><i /></span>
          <span className="sample-columns">
            {[2, 1, 1].map((count, column) => (
              <span key={column}>
                <i />
                <b />
                {count === 2 && <b />}
              </span>
            ))}
          </span>
        </span>
      </span>
    </span>
  );
}

/** Escolha do tema com uma miniatura de cada um; `data-theme` na miniatura traz as cores dele. */
export function ThemePicker({ value, onChange }: { value: Theme; onChange: (theme: Theme) => void }) {
  return (
    <fieldset className="settings-themes">
      <legend>Aparência <small>O tema muda na hora em todo o app</small></legend>
      <div className="theme-options">
        {THEMES.map((t) => (
          <label key={t.id} className="theme-option set-label">
            <input type="radio" name="theme" value={t.id} checked={value === t.id} onChange={() => onChange(t.id)} />
            <BoardSample theme={t.id} />
            <span className="theme-caption">
              <b>{t.label}</b>
              <small>{t.hint}</small>
              <span aria-hidden="true"><CheckIcon /></span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
