import { and, asc, count, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { callLogs, formSubmissions } from "@shared/schema";
import { db } from "../db";
import {
  formatRotationSummary,
  runSaltRotation,
  type CallLogRotationRow,
  type FormSubmissionRotationRow,
  type RotationStore,
  type RotationSummary,
} from "./rotate-encryption-salt";

const DEFAULT_BATCH_SIZE = 100;

function requireRotationEnv(): { current: string; previous?: string } {
  const current = process.env.ENCRYPTION_SALT;
  if (!current) {
    throw new Error("ENCRYPTION_SALT is required. Refusing to run.");
  }
  if (!process.env.SHOPIFY_API_SECRET) {
    throw new Error("SHOPIFY_API_SECRET is required for encryption key derivation. Refusing to run.");
  }
  const previous = process.env.ENCRYPTION_SALT_PREVIOUS || undefined;
  return { current, previous };
}

function drizzleStore(): RotationStore {
  return {
    async listStoreIds(): Promise<string[]> {
      const formStores = await db
        .selectDistinct({ storeId: formSubmissions.storeId })
        .from(formSubmissions)
        .where(isNotNull(formSubmissions.storeId));
      const callStores = await db
        .selectDistinct({ storeId: callLogs.storeId })
        .from(callLogs)
        .where(isNotNull(callLogs.storeId));
      const ids = new Set<string>();
      for (const row of formStores) {
        if (row.storeId) ids.add(row.storeId);
      }
      for (const row of callStores) {
        if (row.storeId) ids.add(row.storeId);
      }
      return Array.from(ids).sort();
    },

    async loadFormSubmissions(storeId, afterId, limit): Promise<FormSubmissionRotationRow[]> {
      const filters = [eq(formSubmissions.storeId, storeId)];
      if (afterId) filters.push(gt(formSubmissions.id, afterId));
      const rows = await db
        .select({
          id: formSubmissions.id,
          storeId: formSubmissions.storeId,
          data: formSubmissions.data,
        })
        .from(formSubmissions)
        .where(and(...filters))
        .orderBy(asc(formSubmissions.id))
        .limit(limit);
      return rows.flatMap((row) => {
        if (!row.storeId) return [];
        return [{
          id: row.id,
          storeId: row.storeId,
          data: (row.data ?? null) as Record<string, unknown> | null,
        }];
      });
    },

    async loadCallLogs(storeId, afterId, limit): Promise<CallLogRotationRow[]> {
      const filters = [eq(callLogs.storeId, storeId)];
      if (afterId) filters.push(gt(callLogs.id, afterId));
      const rows = await db
        .select({
          id: callLogs.id,
          storeId: callLogs.storeId,
          fromNumber: callLogs.fromNumber,
        })
        .from(callLogs)
        .where(and(...filters))
        .orderBy(asc(callLogs.id))
        .limit(limit);
      return rows.flatMap((row) => {
        if (!row.storeId) return [];
        return [{ id: row.id, storeId: row.storeId, fromNumber: row.fromNumber }];
      });
    },

    async saveFormSubmission(id, storeId, data): Promise<void> {
      await db
        .update(formSubmissions)
        .set({ data: data as Record<string, string> })
        .where(and(eq(formSubmissions.id, id), eq(formSubmissions.storeId, storeId)));
    },

    async saveCallFromNumber(id, storeId, fromNumber): Promise<void> {
      await db
        .update(callLogs)
        .set({ fromNumber })
        .where(and(eq(callLogs.id, id), eq(callLogs.storeId, storeId)));
    },
  };
}

async function countRowsWithoutStore(): Promise<number> {
  const [forms] = await db
    .select({ value: count() })
    .from(formSubmissions)
    .where(isNull(formSubmissions.storeId));
  const [calls] = await db
    .select({ value: count() })
    .from(callLogs)
    .where(isNull(callLogs.storeId));
  return Number(forms?.value ?? 0) + Number(calls?.value ?? 0);
}

export async function executeSaltRotation(options: { apply: boolean; batchSize?: number }): Promise<RotationSummary> {
  const salts = requireRotationEnv();
  const summary = await runSaltRotation(drizzleStore(), {
    apply: options.apply,
    batchSize: options.batchSize ?? DEFAULT_BATCH_SIZE,
    salts,
  });
  summary.rowsWithoutStore = await countRowsWithoutStore();
  return summary;
}

export async function executeAndPrintSaltRotation(options: { apply: boolean; batchSize?: number }): Promise<RotationSummary> {
  const summary = await executeSaltRotation(options);
  console.log(formatRotationSummary(summary));
  return summary;
}
