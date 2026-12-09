import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const readerEntry = 'spikes/reader/index.html';
const reader = resolve(import.meta.dirname, readerEntry);

export default defineConfig({
  base: '/scout-next/',
  build: { rolldownOptions: { input: ['index.html', reader] } },
  plugins: [
    {
      name: 'scout-html',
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
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          // The iPad URL stays short while the spike source stays under spikes/.
          const html = bundle[readerEntry];
          if (html?.type !== 'asset') throw new Error(`Missing ${readerEntry}`);
          this.emitFile({ type: 'asset', fileName: 'spike-reader/index.html', source: html.source });
          Reflect.deleteProperty(bundle, readerEntry);
        },
      },
    },
  ],
});
