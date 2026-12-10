import { resolve } from 'node:path';
import { build, defineConfig } from 'vite';
import { injectManifest } from 'workbox-build';

const app = resolve(import.meta.dirname, 'index.html');
const reader = resolve(import.meta.dirname, 'spikes/reader/index.html');
const manifestFile = 'manifest.webmanifest';

export default defineConfig(({ command }) => {
  const identity = process.env.SCOUT_BUILD_IDENTITY ?? 'preview';
  if (identity !== 'preview' && identity !== 'production') {
    throw new Error('SCOUT_BUILD_IDENTITY must be preview or production');
  }
  const base = identity === 'preview' ? '/scout-next/' : '/scholar-dashboard/';
  const name = identity === 'preview' ? 'Scout Preview' : 'Scout';
  const define = { 'import.meta.env.SCOUT_BUILD_IDENTITY': JSON.stringify(identity) };
  const manifest = {
    id: './',
    name,
    short_name: name,
    description: 'Your research papers, ranked by your interests.',
    start_url: './#all',
    scope: './',
    display: 'standalone',
    background_color: '#000000',
    theme_color: '#000000',
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  };

  return {
    base,
    define: command === 'build' ? define : {},
    build: { rolldownOptions: { input: [app, reader] } },
    plugins: [{
      name: 'scout-html',
      apply: 'build',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          this.emitFile({ type: 'asset', fileName: manifestFile, source: JSON.stringify(manifest) });
          const html = bundle['index.html'];
          if (html?.type === 'asset') this.emitFile({ type: 'asset', fileName: '404.html', source: html.source });
        },
      },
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
                ? ["connect-src 'self' https://arxiv.org", "img-src blob:", "worker-src 'self'"]
                : ["connect-src 'self' https://api.github.com",
                    "img-src 'self' blob: https://arxiv.org https://export.arxiv.org",
                    "media-src 'self' https://sites.google.com https://*.github.io",
                    "frame-src https://www.youtube-nocookie.com",
                    "manifest-src 'self'", "worker-src 'self'"]),
              "base-uri 'none'",
            ].join('; '),
          },
          injectTo: 'head-prepend',
        }];
      },
      async writeBundle({ dir }, bundle) {
        if (!dir) throw new Error('Scout needs a build output directory');
        const worker = resolve(dir, 'sw.js');
        await build({
          base,
          define,
          configFile: false,
          publicDir: false,
          logLevel: 'warn',
          build: {
            outDir: dir,
            emptyOutDir: false,
            rolldownOptions: {
              input: 'src/platform/sw.ts',
              output: { format: 'iife', entryFileNames: 'sw.js' },
            },
          },
        });
        const entry = Object.values(bundle).find((file) => file.type === 'chunk' && file.facadeModuleId === app);
        if (!entry) throw new Error('The Scout app entry is missing');
        const assets = new Set([entry.fileName]);
        for (const path of assets) {
          const file = bundle[path];
          if (file?.type !== 'chunk') continue;
          for (const dependency of [
            ...file.imports,
            ...file.dynamicImports,
            ...(file.viteMetadata?.importedAssets ?? []),
            ...(file.viteMetadata?.importedCss ?? []),
          ]) {
            if (bundle[dependency]) assets.add(dependency);
          }
        }
        const { warnings } = await injectManifest({
          swSrc: worker,
          swDest: worker,
          globDirectory: dir,
          globPatterns: ['index.html', manifestFile, ...manifest.icons.map(({ src }) => src), ...assets],
        });
        if (warnings.length) throw new Error(warnings.join('\n'));
      },
    }],
  };
});
