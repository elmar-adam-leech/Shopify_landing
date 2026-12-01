import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "server/lib/crypto.test.ts",
      "server/lib/rotate-encryption-salt.test.ts",
    ],
  },
});
