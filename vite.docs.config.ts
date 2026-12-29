import path from 'node:path';
import mdx from '@mdx-js/rollup';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * The MDX playground of `src/docs`, which is not published: `pnpm build-docs` writes it to `dist-docs`.
 */
export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/docs'),
  plugins: [
    // Before the React plugin, which is given the JSX it writes
    { enforce: 'pre', ...mdx() },
    react({ include: /\.(mdx|tsx?)$/ }),
  ],
  build: {
    target: 'es2022',
    outDir: path.resolve(import.meta.dirname, 'dist-docs'),
    // Outside the root, so it is not emptied unless told to
    emptyOutDir: true,
  },
});
