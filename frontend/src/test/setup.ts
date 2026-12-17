import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import i18n from '../i18n';

// jsdom has no object URLs (photo previews) and no scrolling.
URL.createObjectURL = vi.fn(() => 'blob:https://app.test/preview');
URL.revokeObjectURL = vi.fn();
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});
