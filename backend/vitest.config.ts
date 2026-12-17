import { configDefaults, defineConfig } from 'vitest/config';

// Vitest 4 no longer excludes dist/ by default; keep compiled tests out of the run.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'dist/**'],
  },
});
