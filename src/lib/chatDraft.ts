/** O texto que não chegou ao terminal volta ao campo, antes do que a pessoa já escreveu depois. */
export const restoreDraft = (failed: string, current: string) => (current.trim() ? `${failed}\n\n${current}` : failed);
