const KEY = 'rolelens.workspace';

/** The workspace id is remembered in the browser so a reload brings the user back. */
export const workspaceStore = {
  get(): string | null {
    try {
      return window.localStorage.getItem(KEY);
    } catch {
      return null; // storage can be disabled (private mode)
    }
  },
  set(id: string): void {
    try {
      window.localStorage.setItem(KEY, id);
    } catch {
      /* the URL still carries the id */
    }
  },
  clear(): void {
    try {
      window.localStorage.removeItem(KEY);
    } catch {
      /* nothing to clear */
    }
  },
};
