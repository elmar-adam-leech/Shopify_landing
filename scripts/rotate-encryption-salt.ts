import { parseRotationArgs } from "../server/lib/rotate-encryption-salt";

function requireEnv(name: string): void {
  if (!process.env[name]) {
    console.error(`${name} is required. Refusing to run.`);
    process.exit(1);
  }
}

async function main(): Promise<void> {
  let apply = false;
  try {
    apply = parseRotationArgs(process.argv.slice(2)).apply;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid arguments");
    process.exit(1);
  }

  requireEnv("ENCRYPTION_SALT");
  requireEnv("SHOPIFY_API_SECRET");
  if (!process.env.DATABASE_URL && !process.env.NEON_SECRET) {
    console.error("DATABASE_URL or NEON_SECRET is required. Refusing to run.");
    process.exit(1);
  }

  const { executeAndPrintSaltRotation } = await import("../server/lib/rotate-encryption-salt-db");
  const summary = await executeAndPrintSaltRotation({ apply });
  if (summary.failedRowIds.length > 0) {
    process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Rotation failed");
  process.exit(1);
});
