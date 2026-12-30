import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Windows CurrentUser DPAPI and real CLI subprocess integration tests need more than 5s under load.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    // Portable subprocess tests need an empty keyring, independent of the host's D-Bus session.
    env: process.platform === 'linux'
      ? { PATH: `${join(import.meta.dirname, 'tests/fixtures/empty-keyring')}:${process.env.PATH}` }
      : {},
  },
});
