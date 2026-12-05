import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom does not implement these; the components only need them to exist.
Element.prototype.scrollTo = () => undefined;
Element.prototype.scrollIntoView = () => undefined;
