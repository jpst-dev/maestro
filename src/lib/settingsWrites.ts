import type { Settings } from "./storage";

/** Forms submit snapshots. Only their edits may be applied to newer preferences. */
export function changedSettings(previous: Settings, next: Settings): Partial<Settings> {
  const keys = Object.keys(next) as (keyof Settings)[];
  return Object.fromEntries(keys.filter(key =>
    key !== "feedbackModes" && key !== "meproFlow" &&
    JSON.stringify(previous[key]) !== JSON.stringify(next[key])
  ).map(key => [key, next[key]]));
}

/** One writer per App. Never publish an activation before storage has accepted it. */
export function settingsWrites(initial: Settings, save: (value: Settings) => Promise<void>, publish: (value: Settings) => void) {
  let confirmed = initial;
  let tail = Promise.resolve();
  const pending: Partial<Settings>[] = [];
  const formView = () => pending.reduce<Settings>((value, patch) => ({ ...value, ...patch }), confirmed);
  return {
    formView,
    // Include prior form intentions even when storage has not acknowledged them.
    // Only forms see this projection. Executors always use confirmed settings.
    form(next: Settings, previous = formView()) {
      const patch = changedSettings(previous, next);
      if (!Object.keys(patch).length) return Promise.resolve();
      pending.push(patch);
      return this.write(() => patch).finally(() => { pending.shift(); });
    },
    load(value: Settings) {
      confirmed = value;
      publish(value);
    },
    write(patch: (current: Settings) => Partial<Settings>) {
      const operation = tail.then(async () => {
        const next = { ...confirmed, ...patch(confirmed) };
        await save(next);
        confirmed = next;
        publish(next);
      });
      // Failure belongs to its caller. Later edits still start at the last success.
      tail = operation.catch(() => {});
      return operation;
    },
  };
}
