import path from "node:path";
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

/** Retention tests run with a tiny RETENTION_HOURS override (~1.4s) so sweeps/GC happen in real time. */
export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(__dirname, "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            SESSION_SECRET: "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100",
            CHAT_MASTER_KEY: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
            RETENTION_HOURS: "0.0004"
          }
        }
      })
    ],
    test: {
      include: ["test/**/*.retention.test.ts"],
      setupFiles: ["./test/apply-migrations.ts"]
    }
  };
});
