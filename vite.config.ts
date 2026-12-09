import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const reader = resolve(import.meta.dirname, 'spikes/reader/index.html');

export default defineConfig({
  base: '/scout-next/',
  build: { rolldownOptions: { input: ['index.html', reader] } },
  plugins: [
    react(),
    {
      name: 'scout-content-security-policy',
      apply: 'build',
      transformIndexHtml(_html, { filename }) {
        return [{
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: [
              "default-src 'none'",
              "script-src 'self'",
              "style-src 'self'",
              "font-src 'self'",
              ...(filename === reader
                ? ["connect-src 'self' https://arxiv.org", "worker-src 'self'"]
                : ["connect-src 'none'"]),
              "base-uri 'none'",
            ].join('; '),
          },
          injectTo: 'head-prepend',
        }];
      },
    },
  ],
});
