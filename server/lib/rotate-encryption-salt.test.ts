import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { clearDerivedKeyCache, decryptPiiWithSalt, encryptPiiWithSalt } from "./crypto.ts";
import {
  formatRotationSummary,
  parseRotationArgs,
  rotatePiiValue,
  runSaltRotation,
  type CallLogRotationRow,
  type FormSubmissionRotationRow,
  type RotationStore,
} from "./rotate-encryption-salt.ts";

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
      return Array.from(ids).sort();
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
    assert.equal(parseRotationArgs([]).apply, false);
    assert.equal(parseRotationArgs(["--dry-run"]).apply, false);
    assert.equal(parseRotationArgs(["--apply"]).apply, true);
  });

  it("rejects conflicting or unknown flags", () => {
    assert.throws(() => parseRotationArgs(["--apply", "--dry-run"]), /only one/);
    assert.throws(() => parseRotationArgs(["--force"]), /Unknown argument/);
  });
});

describe("runSaltRotation", () => {
  const salts = { current: CURRENT, previous: PREVIOUS };

  it("re-encrypts previous-salt ciphertext so it decrypts with the new salt only", async () => {
    const email = encryptPiiWithSalt(SAMPLE, STORE_A, PREVIOUS);
    const fromNumber = encryptPiiWithSalt("+15555550100", STORE_A, PREVIOUS);
    assert.ok(email && fromNumber);
    const mem = memoryStore({
      forms: [{
        id: "form-1",
        storeId: STORE_A,
        data: { email, note: "keep-me" },
      }],
      calls: [{ id: "call-1", storeId: STORE_A, fromNumber }],
    });

    const summary = await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });

    assert.equal(summary.formRowsWritten, 1);
    assert.equal(summary.callRowsWritten, 1);
    assert.deepEqual(summary.failedRowIds, []);
    assert.equal(mem.forms[0].data?.note, "keep-me");
    assert.equal(decryptPiiWithSalt(String(mem.forms[0].data?.email), STORE_A, CURRENT), SAMPLE);
    assert.equal(decryptPiiWithSalt(String(mem.forms[0].data?.email), STORE_A, PREVIOUS), null);
    assert.equal(decryptPiiWithSalt(mem.calls[0].fromNumber, STORE_A, CURRENT), "+15555550100");
    assert.equal(decryptPiiWithSalt(mem.calls[0].fromNumber, STORE_A, PREVIOUS), null);
  });

  it("is idempotent when run again", async () => {
    const email = encryptPiiWithSalt(SAMPLE, STORE_A, PREVIOUS);
    assert.ok(email);
    const mem = memoryStore({
      forms: [{ id: "form-1", storeId: STORE_A, data: { email } }],
      calls: [],
    });

    await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });
    const first = String(mem.forms[0].data?.email);
    const again = await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });

    assert.equal(again.formRowsToWrite, 0);
    assert.equal(again.formRowsWritten, 0);
    assert.deepEqual(again.failedRowIds, []);
    assert.equal(again.alreadyCurrent, 1);
    assert.deepEqual(mem.saves, ["form:form-1"]);
    assert.equal(mem.forms[0].data?.email, first);
    assert.equal(decryptPiiWithSalt(first, STORE_A, CURRENT), SAMPLE);
  });

  it("leaves a row that fails both salts and logs only its id", async () => {
    const email = encryptPiiWithSalt(SAMPLE, STORE_A, UNRELATED);
    assert.ok(email);
    const mem = memoryStore({
      forms: [{ id: "form-9", storeId: STORE_A, data: { email, city: "Ada" } }],
      calls: [],
    });

    const dry = await runSaltRotation(mem.store, { apply: false, batchSize: 10, salts });
    assert.equal(dry.mode, "dry-run");
    assert.deepEqual(dry.failedRowIds, ["form-9"]);
    assert.equal(dry.formRowsWritten, 0);
    assert.deepEqual(mem.saves, []);
    assert.equal(mem.forms[0].data?.email, email);

    const applied = await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });
    assert.deepEqual(applied.failedRowIds, ["form-9"]);
    assert.equal(applied.formRowsToWrite, 0);
    assert.deepEqual(mem.saves, []);
    assert.equal(mem.forms[0].data?.email, email);
    assert.equal(mem.forms[0].data?.city, "Ada");

    const text = formatRotationSummary(applied);
    assert.equal(text.includes("form-9"), true);
    assert.equal(text.includes(SAMPLE), false);
    assert.equal(text.includes(CURRENT), false);
    assert.equal(text.includes(PREVIOUS), false);
    assert.equal(text.includes(UNRELATED), false);
  });

  it("encrypts legacy plaintext and does not write on dry-run", async () => {
    const mem = memoryStore({
      forms: [{ id: "form-2", storeId: STORE_A, data: { email: SAMPLE } }],
      calls: [{ id: "call-2", storeId: STORE_A, fromNumber: "+15555550101" }],
    });

    const dry = await runSaltRotation(mem.store, { apply: false, batchSize: 10, salts });
    assert.equal(dry.formRowsToWrite, 1);
    assert.equal(dry.callRowsToWrite, 1);
    assert.equal(dry.formRowsWritten, 0);
    assert.equal(dry.legacyPlaintext, 2);
    assert.deepEqual(mem.saves, []);
    assert.equal(mem.forms[0].data?.email, SAMPLE);

    const applied = await runSaltRotation(mem.store, { apply: true, batchSize: 10, salts });
    assert.equal(applied.formRowsWritten, 1);
    assert.equal(applied.callRowsWritten, 1);
    assert.equal(decryptPiiWithSalt(String(mem.forms[0].data?.email), STORE_A, CURRENT), SAMPLE);
    assert.equal(decryptPiiWithSalt(mem.calls[0].fromNumber, STORE_A, CURRENT), "+15555550101");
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
    assert.ok(lastFirstStore >= 0);
    assert.ok(firstOtherStore > lastFirstStore);
    assert.ok(formLoads.filter((entry) => entry === `form:${STORE_A}`).length > 1);
  });
});

describe("rotatePiiValue", () => {
  it("skips values that already use the new salt", () => {
    const cipher = encryptPiiWithSalt(SAMPLE, STORE_A, CURRENT);
    assert.ok(cipher);
    const result = rotatePiiValue(cipher, STORE_A, { current: CURRENT, previous: PREVIOUS });
    assert.equal(result.action, "already-current");
    assert.equal(result.value, cipher);
  });
});
