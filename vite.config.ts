import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/scout-next/',
  plugins: [
    react(),
    {
      name: 'scout-content-security-policy',
      apply: 'build',
      transformIndexHtml() {
        return [{
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: [
              "default-src 'none'",
              "script-src 'self'",
              "style-src 'self'",
              "font-src 'self'",
              "connect-src 'none'",
              "base-uri 'none'",
            ].join('; '),
          },
          injectTo: 'head-prepend',
        }];
      },
    },
  ],
});
