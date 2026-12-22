import { defineConfig } from 'vite';

export default defineConfig({
  build: { chunkSizeWarningLimit: 1200 },
  // in dev the game server (npm run server) runs on 7777; forward the multiplayer socket to it
  server: {
    proxy: { '/ws': { target: 'ws://localhost:7777', ws: true } },
    // build output, Blender sources and screenshots don't need watching (locked files crash the watcher)
    watch: { ignored: ['**/dist*/**', '**/blender/**', '**/shots/**', '**/data/**', '**/server/**'] },
  },
});
