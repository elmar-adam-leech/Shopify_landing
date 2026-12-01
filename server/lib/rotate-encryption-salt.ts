import { decryptPiiWithSalt, encryptPiiWithSalt, isEncryptedPiiValue, PII_FIELD_NAMES } from "./crypto";

export interface SaltPair {
  current: string;
  previous?: string;
}

export type RotateAction = "empty" | "already-current" | "reencrypted" | "legacy-plaintext" | "failed";

export interface RotateFieldResult {
  action: RotateAction;
  value: string | null;
}

export interface FormSubmissionRotationRow {
  id: string;
  storeId: string;
  data: Record<string, unknown> | null;
}

export interface CallLogRotationRow {
  id: string;
  storeId: string;
  fromNumber: string;
}

export interface RotationStore {
  listStoreIds(): Promise<string[]>;
  loadFormSubmissions(storeId: string, afterId: string | null, limit: number): Promise<FormSubmissionRotationRow[]>;
  loadCallLogs(storeId: string, afterId: string | null, limit: number): Promise<CallLogRotationRow[]>;
  saveFormSubmission(id: string, storeId: string, data: Record<string, unknown>): Promise<void>;
  saveCallFromNumber(id: string, storeId: string, fromNumber: string): Promise<void>;
}

export interface RotationSummary {
  mode: "dry-run" | "apply";
  stores: number;
  formRowsScanned: number;
  formRowsToWrite: number;
  formRowsWritten: number;
  callRowsScanned: number;
  callRowsToWrite: number;
  callRowsWritten: number;
  alreadyCurrent: number;
  reencrypted: number;
  legacyPlaintext: number;
  rowsWithoutStore: number;
  failedRowIds: string[];
}

export interface RotationOptions {
  apply: boolean;
  batchSize: number;
  salts: SaltPair;
}

export function parseRotationArgs(argv: string[]): { apply: boolean } {
  const flags = argv.filter((arg) => arg !== "--");
  const unknown = flags.filter((arg) => arg.startsWith("-") && arg !== "--apply" && arg !== "--dry-run");
  if (unknown.length > 0) {
    throw new Error("Unknown argument. Use --dry-run (default) or --apply.");
  }
  const apply = flags.includes("--apply");
  const dryRun = flags.includes("--dry-run");
  if (apply && dryRun) {
    throw new Error("Use only one of --apply or --dry-run.");
  }
  return { apply };
}

/**
 * Rewrite one stored string onto the current salt.
 * Already-current values are left as-is. Legacy plaintext is encrypted.
 * Ciphertext that fails both salts is returned unchanged with action "failed".
 */
export function rotatePiiValue(
  value: string | null | undefined,
  storeId: string,
  salts: SaltPair,
): RotateFieldResult {
  if (value === null || value === undefined || value === "") {
    return { action: "empty", value: value ?? null };
  }
  if (!storeId || !salts.current) {
    return { action: "failed", value };
  }

  if (!isEncryptedPiiValue(value)) {
    const encrypted = encryptPiiWithSalt(value, storeId, salts.current);
    if (!encrypted) return { action: "failed", value };
    return { action: "legacy-plaintext", value: encrypted };
  }

  if (decryptPiiWithSalt(value, storeId, salts.current) !== null) {
    return { action: "already-current", value };
  }

  if (salts.previous && salts.previous !== salts.current) {
    const plain = decryptPiiWithSalt(value, storeId, salts.previous);
    if (plain !== null) {
      const encrypted = encryptPiiWithSalt(plain, storeId, salts.current);
      if (!encrypted) return { action: "failed", value };
      return { action: "reencrypted", value: encrypted };
    }
  }

  return { action: "failed", value };
}

export function rotateFormData(
  data: Record<string, unknown>,
  storeId: string,
  salts: SaltPair,
): {
  data: Record<string, unknown>;
  changed: boolean;
  failed: boolean;
  alreadyCurrent: number;
  reencrypted: number;
  legacyPlaintext: number;
} {
  const next: Record<string, unknown> = { ...data };
  let changed = false;
  let failed = false;
  let alreadyCurrent = 0;
  let reencrypted = 0;
  let legacyPlaintext = 0;

  for (const field of PII_FIELD_NAMES) {
    if (!Object.prototype.hasOwnProperty.call(data, field)) continue;
    const raw = data[field];
    if (raw === null || raw === undefined || raw === "") continue;
    if (typeof raw !== "string") {
      failed = true;
      continue;
    }
    const result = rotatePiiValue(raw, storeId, salts);
    if (result.action === "failed") {
      failed = true;
      continue;
    }
    if (result.action === "already-current") alreadyCurrent += 1;
    if (result.action === "reencrypted") {
      reencrypted += 1;
      next[field] = result.value;
      changed = true;
    }
    if (result.action === "legacy-plaintext") {
      legacyPlaintext += 1;
      next[field] = result.value;
      changed = true;
    }
  }

  if (failed) {
    return { data, changed: false, failed: true, alreadyCurrent: 0, reencrypted: 0, legacyPlaintext: 0 };
  }
  return {
    data: changed ? next : data,
    changed,
    failed: false,
    alreadyCurrent,
    reencrypted,
    legacyPlaintext,
  };
}

export function emptyRotationSummary(apply: boolean): RotationSummary {
  return {
    mode: apply ? "apply" : "dry-run",
    stores: 0,
    formRowsScanned: 0,
    formRowsToWrite: 0,
    formRowsWritten: 0,
    callRowsScanned: 0,
    callRowsToWrite: 0,
    callRowsWritten: 0,
    alreadyCurrent: 0,
    reencrypted: 0,
    legacyPlaintext: 0,
    rowsWithoutStore: 0,
    failedRowIds: [],
  };
}

function noteFailure(summary: RotationSummary, rowId: string): void {
  if (!summary.failedRowIds.includes(rowId)) {
    summary.failedRowIds.push(rowId);
  }
}

export function formatRotationSummary(summary: RotationSummary): string {
  const lines = [
    `mode: ${summary.mode}`,
    `stores: ${summary.stores}`,
    `form rows scanned: ${summary.formRowsScanned}`,
    `form rows to write: ${summary.formRowsToWrite}`,
    `form rows written: ${summary.formRowsWritten}`,
    `call rows scanned: ${summary.callRowsScanned}`,
    `call rows to write: ${summary.callRowsToWrite}`,
    `call rows written: ${summary.callRowsWritten}`,
    `fields already on new salt: ${summary.alreadyCurrent}`,
    `fields re-encrypted from previous salt: ${summary.reencrypted}`,
    `legacy plaintext fields encrypted: ${summary.legacyPlaintext}`,
    `rows without store id: ${summary.rowsWithoutStore}`,
    `failed rows left unchanged: ${summary.failedRowIds.length}`,
    summary.failedRowIds.length === 0 ? "failed row ids: none" : "failed row ids:",
    ...summary.failedRowIds,
  ];
  return lines.join("\n");
}

async function pageRows<T extends { id: string }>(
  load: (afterId: string | null, limit: number) => Promise<T[]>,
  handle: (row: T) => Promise<void>,
  batchSize: number,
): Promise<void> {
  let afterId: string | null = null;
  for (;;) {
    const batch = await load(afterId, batchSize);
    if (batch.length === 0) return;
    for (const row of batch) {
      await handle(row);
    }
    afterId = batch[batch.length - 1].id;
    if (batch.length < batchSize) return;
  }
}

/**
 * One store at a time, then the next. Dry-run counts writes and does not call save.
 * A row that fails either salt is not written. Re-running is safe.
 */
export async function runSaltRotation(store: RotationStore, options: RotationOptions): Promise<RotationSummary> {
  const summary = emptyRotationSummary(options.apply);
  const storeIds = await store.listStoreIds();
  summary.stores = storeIds.length;
  const batchSize = options.batchSize > 0 ? options.batchSize : 100;

  for (const storeId of storeIds) {
    await pageRows(
      (afterId, limit) => store.loadFormSubmissions(storeId, afterId, limit),
      async (row) => {
        summary.formRowsScanned += 1;
        if (!row.data || typeof row.data !== "object") return;
        const rotated = rotateFormData(row.data, storeId, options.salts);
        if (rotated.failed) {
          noteFailure(summary, row.id);
          return;
        }
        summary.alreadyCurrent += rotated.alreadyCurrent;
        summary.reencrypted += rotated.reencrypted;
        summary.legacyPlaintext += rotated.legacyPlaintext;
        if (!rotated.changed) return;
        summary.formRowsToWrite += 1;
        if (!options.apply) return;
        await store.saveFormSubmission(row.id, storeId, rotated.data);
        summary.formRowsWritten += 1;
      },
      batchSize,
    );

    await pageRows(
      (afterId, limit) => store.loadCallLogs(storeId, afterId, limit),
      async (row) => {
        summary.callRowsScanned += 1;
        const rotated = rotatePiiValue(row.fromNumber, storeId, options.salts);
        if (rotated.action === "failed") {
          noteFailure(summary, row.id);
          return;
        }
        if (rotated.action === "already-current") summary.alreadyCurrent += 1;
        if (rotated.action === "reencrypted") summary.reencrypted += 1;
        if (rotated.action === "legacy-plaintext") summary.legacyPlaintext += 1;
        if (rotated.action !== "reencrypted" && rotated.action !== "legacy-plaintext") return;
        if (!rotated.value) {
          noteFailure(summary, row.id);
          return;
        }
        summary.callRowsToWrite += 1;
        if (!options.apply) return;
        await store.saveCallFromNumber(row.id, storeId, rotated.value);
        summary.callRowsWritten += 1;
      },
      batchSize,
    );
  }

  return summary;
}
