/**
 * unpdf ships ESM-only type declarations, which the CommonJS module
 * resolution used by this project cannot see. Only the two functions we
 * call are declared. At runtime Node (22.12+) loads the ESM build directly.
 */
declare module 'unpdf' {
  export function getDocumentProxy(data: Uint8Array): Promise<unknown>;
  export function extractText(
    pdf: unknown,
    options: { mergePages: false },
  ): Promise<{ totalPages: number; text: string[] }>;
}
