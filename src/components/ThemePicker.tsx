import { THEMES, type Theme } from "../lib/theme";

/** Escolha do tema com uma miniatura de cada um; `data-theme` na miniatura traz as cores dele. */
export function ThemePicker({ value, onChange }: { value: Theme; onChange: (theme: Theme) => void }) {
  return (
    <fieldset className="theme-picker">
      <legend className="set-group-title">Tema</legend>
      {THEMES.map((t) => (
        <label key={t.id} className="theme-card">
          <input type="radio" name="theme" value={t.id} checked={value === t.id} onChange={() => onChange(t.id)} />
          <span className="theme-mini" data-theme={t.id} aria-hidden="true">
            <span className="theme-mini-side">
              <i />
              <i data-on />
              <i />
              <i />
            </span>
            <span className="theme-mini-main">
              <b />
              <span className="theme-mini-card" data-tone="attention" />
              <span className="theme-mini-card" data-tone="merged" />
              <u />
            </span>
          </span>
          <span className="theme-name">{t.label}</span>
          <span className="theme-hint">{t.hint}</span>
        </label>
      ))}
    </fieldset>
  );
}
