import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config';

// Generates the app icons from public/logo.svg:
//   npx pwa-assets-generator
export default defineConfig({
  preset: {
    ...minimal2023Preset,
    maskable: { ...minimal2023Preset.maskable, resizeOptions: { background: '#0b0a12' } },
    apple: { ...minimal2023Preset.apple, resizeOptions: { background: '#0b0a12' } },
  },
  images: ['public/logo.svg'],
});
