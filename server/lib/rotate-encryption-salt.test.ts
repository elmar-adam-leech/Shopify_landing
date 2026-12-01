import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decryptPiiWithSalt, encryptPiiWithSalt, clearDerivedKeyCache } from "./crypto";
import {
  formatRotationSummary,
  parseRotationArgs,
  rotatePiiValue,
  runSaltRotation,
  type CallLogRotationRow,
  type FormSubmissionRotationRow,
  type RotationStore,
} from "./rotate-encryption-salt";

const CURRENT = "fake-encryption-salt-current";
const PREVIOUS = "fake-encryption-salt-previous";
const UNRELATED = "fake-encryption-salt-unrelated";
const SECRET = "fake-shopify-api-secret";
const STORE_A = "store-a";
const STORE_B = "store-b";
const SAMPLE = "ada@example.com";

beforeEach(() => {
  clearDerivedKeyCache();
  process.env.NODE_ENV = "test";
  process.env.SHOPIFY_API_SECRET = SECRET;
  process.env.ENCRYPTION_SALT = CURRENT;
  delete process.env.ENCRYPTION_SALT_PREVIOUS;
});

afterEach(() => {
  clearDerivedKeyCache();
  delete process.env.ENCRYPTION_SALT;
  delete process.env.ENCRYPTION_SALT_PREVIOUS;
  delete process.env.SHOPIFY_API_SECRET;
});

function memoryStore(seed: { forms: FormSubmissionRotationRow[]; calls: CallLogRotationRow[] }) {
  const forms = seed.forms.map((row) => ({ ...row, data: row.data ? { ...row.data } : null }));
  const calls = seed.calls.map((row) => ({ ...row }));
  const saves: string[] = [];
  const loads: string[] = [];

  const store: RotationStore = {
    async listStoreIds() {
      const ids = new Set<string>();
      for (const row of forms) ids.add(row.storeId);
      for (const row of calls) ids.add(row.storeId);
      return [...ids].sort();
    },
    async loadFormSubmissions(storeId, afterId, limit) {
      loads.push(`form:${storeId}`);
      return forms
        .filter((row) => row.storeId === storeId && (afterId === null || row.id > afterId))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, limit)
        .map((row) => ({ ...row, data: row.data ? { ...row.data } : null }));
    },
    async loadCallLogs(storeId, afterId, limit) {
      loads.push(`call:${storeId}`);
      return calls
        .filter((row) => row.storeId === storeId && (afterId === null || row.id > afterId))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },
    async saveFormSubmission(id, storeId, data) {
      const row = forms.find((item) => item.id === id && item.storeId === storeId);
      if (!row) throw new Error("missing form row");
      row.data = { ...data };
      saves.push(`form:${id}`);
    },
    async saveCallFromNumber(id, storeId, fromNumber) {
      const row = calls.find((item) => item.id === id && item.storeId === storeId);
      if (!row) throw new Error("missing call row");
      row.fromNumber = fromNumber;
      saves.push(`call:${id}`);
    },
  };

  return { store, forms, calls, saves, loads };
}

describe("parseRotationArgs", () => {
  it("defaults to dry-run", () => {
    expect(parseRotationArgs([]).apply).toBe(false);
    expect(parseRotationArgs(["--dry-run"]).apply).toBe(false);
    expect(parseRotationArgs(["--apply"]).apply).toBe(true);
  });

  it("rejects conflicting or unknown flags", () => {
    expect(() => parseRotationArgs(["--apply", "--dry-run"])).toThrow(/only one/);
    expect(() => parseRotationArgs(["--force"])).toThrow(/Unknown argument/);
  });
});

describe("runSaltRotation", () => {
  const salts = { current: CURRENT, previous: PREVIOUS };

  it("re-encrypts previous-salt ciphertext so it decrypts with the new salt only", async () => {
    const email = encryptPiiWithSalt(SAMPLE, STORE_A, PREVIOUS);
    const fromNumber = encryptPiiWithSalt("+15555550100", STORE_A, PREVIOUS);
    expect(email && fromNumber).toBeTruthy();
    const mem = memoryStore({
      forms: [{
        id: "form-1",
        storeId: STORE_A,
        data: { email: email as string, note: "keep-me" },
      }],
      calls: [{ id: "call-1", storeId: STORE_A, fromNumber: fromNumber as string }],
    });

    const summary = await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });

    expect(summary.formRowsWritten).toBe(1);
    expect(summary.callRowsWritten).toBe(1);
    expect(summary.failedRowIds).toEqual([]);
    expect(mem.forms[0].data?.note).toBe("keep-me");
    expect(decryptPiiWithSalt(String(mem.forms[0].data?.email), STORE_A, CURRENT)).toBe(SAMPLE);
    expect(decryptPiiWithSalt(String(mem.forms[0].data?.email), STORE_A, PREVIOUS)).toBeNull();
    expect(decryptPiiWithSalt(mem.calls[0].fromNumber, STORE_A, CURRENT)).toBe("+15555550100");
    expect(decryptPiiWithSalt(mem.calls[0].fromNumber, STORE_A, PREVIOUS)).toBeNull();
  });

  it("is idempotent when run again", async () => {
    const email = encryptPiiWithSalt(SAMPLE, STORE_A, PREVIOUS);
    const mem = memoryStore({
      forms: [{ id: "form-1", storeId: STORE_A, data: { email: email as string } }],
      calls: [],
    });

    await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });
    const first = String(mem.forms[0].data?.email);
    const again = await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });

    expect(again.formRowsToWrite).toBe(0);
    expect(again.formRowsWritten).toBe(0);
    expect(again.failedRowIds).toEqual([]);
    expect(again.alreadyCurrent).toBe(1);
    expect(mem.saves).toEqual(["form:form-1"]);
    expect(mem.forms[0].data?.email).toBe(first);
    expect(decryptPiiWithSalt(first, STORE_A, CURRENT)).toBe(SAMPLE);
  });

  it("leaves a row that fails both salts and logs only its id", async () => {
    const email = encryptPiiWithSalt(SAMPLE, STORE_A, UNRELATED);
    const mem = memoryStore({
      forms: [{ id: "form-9", storeId: STORE_A, data: { email: email as string, city: "Ada" } }],
      calls: [],
    });

    const dry = await runSaltRotation(mem.store, { apply: false, batchSize: 10, salts });
    expect(dry.mode).toBe("dry-run");
    expect(dry.failedRowIds).toEqual(["form-9"]);
    expect(dry.formRowsWritten).toBe(0);
    expect(mem.saves).toEqual([]);
    expect(mem.forms[0].data?.email).toBe(email);

    const applied = await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });
    expect(applied.failedRowIds).toEqual(["form-9"]);
    expect(applied.formRowsToWrite).toBe(0);
    expect(mem.saves).toEqual([]);
    expect(mem.forms[0].data?.email).toBe(email);
    expect(mem.forms[0].data?.city).toBe("Ada");

    const text = formatRotationSummary(applied);
    expect(text).toContain("form-9");
    expect(text).not.toContain(SAMPLE);
    expect(text).not.toContain(CURRENT);
    expect(text).not.toContain(PREVIOUS);
    expect(text).not.toContain(UNRELATED);
  });

  it("encrypts legacy plaintext and does not write on dry-run", async () => {
    const mem = memoryStore({
      forms: [{ id: "form-2", storeId: STORE_A, data: { email: SAMPLE } }],
      calls: [{ id: "call-2", storeId: STORE_A, fromNumber: "+15555550101" }],
    });

    const dry = await runSaltRotation(mem.store, { apply: false, batchSize: 10, salts });
    expect(dry.formRowsToWrite).toBe(1);
    expect(dry.callRowsToWrite).toBe(1);
    expect(dry.formRowsWritten).toBe(0);
    expect(dry.legacyPlaintext).toBe(2);
    expect(mem.saves).toEqual([]);
    expect(mem.forms[0].data?.email).toBe(SAMPLE);

    const applied = await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });
    expect(applied.formRowsWritten).toBe(1);
    expect(applied.callRowsWritten).toBe(1);
    expect(decryptPiiWithSalt(String(mem.forms[0].data?.email), STORE_A, CURRENT)).toBe(SAMPLE);
    expect(decryptPiiWithSalt(mem.calls[0].fromNumber, STORE_A, CURRENT)).toBe("+15555550101");
  });

  it("walks one store at a time in batches", async () => {
    const mem = memoryStore({
      forms: [
        { id: "a-1", storeId: STORE_B, data: { email: SAMPLE } },
        { id: "a-2", storeId: STORE_B, data: { email: SAMPLE } },
        { id: "b-1", storeId: STORE_A, data: { email: SAMPLE } },
        { id: "b-2", storeId: STORE_A, data: { email: SAMPLE } },
      ],
      calls: [],
    });

    await runSaltRotation(mem.store, { apply: false, batchSize: 1, salts });

    const formLoads = mem.loads.filter((entry) => entry.startsWith("form:"));
    const firstOtherStore = formLoads.findIndex((entry) => entry === `form:${STORE_B}`);
    const lastFirstStore = formLoads.lastIndexOf(`form:${STORE_A}`);
    expect(lastFirstStore).toBeGreaterThanOrEqual(0);
    expect(firstOtherStore).toBeGreaterThan(lastFirstStore);
    expect(formLoads.filter((entry) => entry === `form:${STORE_A}`).length).toBeGreaterThan(1);
  });
});

describe("rotatePiiValue", () => {
  it("skips values that already use the new salt", () => {
    const cipher = encryptPiiWithSalt(SAMPLE, STORE_A, CURRENT);
    const result = rotatePiiValue(cipher, STORE_A, { current: CURRENT, previous: PREVIOUS });
    expect(result.action).toBe("already-current");
    expect(result.value).toBe(cipher);
  });
});
