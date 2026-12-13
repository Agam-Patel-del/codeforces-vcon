import { defineConfig, build as viteBuild } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { readFileSync } from 'fs';

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf-8'));

function createManifest(targetBrowser) {
  const manifest = {
    manifest_version: 3,
    name: 'Codeforces Vcon',
    version: pkg.version,
    description: 'View your complete Codeforces virtual contest history with predicted rating changes.',
    icons: {
      '16': 'icons/icon16.png',
      '48': 'icons/icon48.png',
      '128': 'icons/icon128.png'
    },
    permissions: [
      'storage',
      'unlimitedStorage'
    ],
    host_permissions: [
      'https://codeforces.com/*',
      'https://*.codeforces.com/*'
    ],
    content_scripts: [
      {
        matches: [
          'https://codeforces.com/*',
          'https://*.codeforces.com/*'
        ],
        js: ['content.js'],
        run_at: 'document_idle'
      }
    ],
    web_accessible_resources: [
      {
        resources: ['virtual-contests.html'],
        matches: ['https://codeforces.com/*', 'https://*.codeforces.com/*']
      }
    ]
  };

  if (targetBrowser === 'firefox') {
    manifest.background = {
      scripts: ['background.js']
    };
    manifest.browser_specific_settings = {
      gecko: {
        id: 'cf-virtual-contests@hatch-glide',
        strict_min_version: '115.0'
      }
    };
  } else {
    manifest.background = {
      service_worker: 'background.js'
    };
  }
  return manifest;
}

/**
 * Emits manifest.json and builds the content script + background script as
 * self-contained IIFE files. Content scripts (and Firefox background
 * scripts) cannot be ES modules, so they must never import shared chunks.
 */
function extensionPlugin(targetBrowser, outDir) {
  return {
    name: 'vcon-extension',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.json',
        source: JSON.stringify(createManifest(targetBrowser), null, 2)
      });
    },
    async closeBundle() {
      const scripts = [
        { entry: 'src/content/content.jsx', name: 'vconContent', fileName: 'content.js' },
        { entry: 'src/background/background.js', name: 'vconBackground', fileName: 'background.js' }
      ];
      for (const script of scripts) {
        await viteBuild({
          configFile: false,
          logLevel: 'warn',
          define: { 'process.env.NODE_ENV': JSON.stringify('production') },
          build: {
            outDir,
            emptyOutDir: false,
            copyPublicDir: false,
            minify: true,
            lib: {
              entry: resolve(__dirname, script.entry),
              name: script.name,
              formats: ['iife'],
              fileName: () => script.fileName
            },
            rollupOptions: {
              output: { inlineDynamicImports: true }
            }
          }
        });
      }
    }
  };
}

export default defineConfig(({ mode }) => {
  const target = process.env.TARGET_BROWSER || (mode === 'firefox' ? 'firefox' : 'chrome');
  const outDir = target === 'firefox' ? 'dist/firefox' : 'dist/chrome';

  return {
    plugins: [react(), extensionPlugin(target, outDir)],
    worker: {
      format: 'es'
    },
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: {
          'virtual-contests': resolve(__dirname, 'virtual-contests.html')
        },
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]'
        }
      }
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src')
      }
    }
  };
});
