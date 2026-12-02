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

main().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "Error";
  const rawCode = typeof error === "object" && error !== null && "code" in error
    ? (error as { code?: unknown }).code
    : undefined;
  const code = typeof rawCode === "string" && /^[A-Za-z0-9_.:-]+$/.test(rawCode) ? rawCode : "";
  console.error(code ? `${name} ${code}` : name);
  process.exit(1);
});
