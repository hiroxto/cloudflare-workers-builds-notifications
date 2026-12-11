import { cloudflare } from "@cloudflare/vite-plugin";

import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  build: {
    // cf deployはビルド結果に含まれるソースマップをアップロードする
    sourcemap: true,
  },
});
