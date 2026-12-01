import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  assertEncryptionReady,
  clearDerivedKeyCache,
  decryptionFailureCount,
  decryptPII,
  decryptPiiWithSalt,
  derivedKeyCacheSize,
  encryptPII,
  encryptPiiWithSalt,
  resetDecryptionFailureCount,
} from "./crypto.ts";

const CURRENT = "fake-encryption-salt-current";
const PREVIOUS = "fake-encryption-salt-previous";
const UNRELATED = "fake-encryption-salt-unrelated";
const SECRET = "fake-shopify-api-secret";
const STORE_A = "store-a";
const STORE_B = "store-b";
const SAMPLE = "ada@example.com";

function captureWarns(run: () => void): string[] {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(" "));
  };
  try {
    run();
  } finally {
    console.warn = original;
  }
  return lines;
}

beforeEach(() => {
  clearDerivedKeyCache();
  resetDecryptionFailureCount();
  process.env.NODE_ENV = "test";
  process.env.ENCRYPTION_SALT = CURRENT;
  delete process.env.ENCRYPTION_SALT_PREVIOUS;
  process.env.SHOPIFY_API_SECRET = SECRET;
});

afterEach(() => {
  clearDerivedKeyCache();
  resetDecryptionFailureCount();
  process.env.NODE_ENV = "test";
  delete process.env.ENCRYPTION_SALT;
  delete process.env.ENCRYPTION_SALT_PREVIOUS;
  delete process.env.SHOPIFY_API_SECRET;
});

describe("encryptPII / decryptPII", () => {
  it("round-trips a value with the current salt", () => {
    const cipher = encryptPII(SAMPLE, STORE_A);
    assert.ok(cipher);
    assert.notEqual(cipher, SAMPLE);
    assert.equal(decryptPII(cipher, STORE_A), SAMPLE);
  });

  it("returns legacy plaintext that is not iv:tag:ciphertext", () => {
    assert.equal(decryptPII("plain-legacy-value", STORE_A), "plain-legacy-value");
    assert.equal(decryptPII("", STORE_A), "");
    assert.equal(decryptPII(null, STORE_A), null);
  });

  it("isolates keys per store", () => {
    const cipher = encryptPII(SAMPLE, STORE_A);
    assert.equal(decryptPII(cipher, STORE_B), null);
    assert.equal(decryptPII(cipher, STORE_A), SAMPLE);
    assert.equal(derivedKeyCacheSize(), 2);
  });

  it("decrypts ciphertext from the previous salt and writes only with the current salt", () => {
    const oldCipher = encryptPiiWithSalt(SAMPLE, STORE_A, PREVIOUS);
    assert.ok(oldCipher);

    process.env.ENCRYPTION_SALT = CURRENT;
    process.env.ENCRYPTION_SALT_PREVIOUS = PREVIOUS;
    resetDecryptionFailureCount();
    assert.equal(decryptPII(oldCipher, STORE_A), SAMPLE);
    assert.equal(decryptionFailureCount(), 0);

    const fresh = encryptPII(SAMPLE, STORE_A);
    delete process.env.ENCRYPTION_SALT_PREVIOUS;
    process.env.ENCRYPTION_SALT = PREVIOUS;
    assert.equal(decryptPII(fresh, STORE_A), null);
    process.env.ENCRYPTION_SALT = CURRENT;
    assert.equal(decryptPII(fresh, STORE_A), SAMPLE);
  });

  it("caches derived keys so a second read does not grow the cache", () => {
    const oldCipher = encryptPiiWithSalt(SAMPLE, STORE_A, PREVIOUS);
    clearDerivedKeyCache();
    process.env.ENCRYPTION_SALT = CURRENT;
    process.env.ENCRYPTION_SALT_PREVIOUS = PREVIOUS;

    assert.equal(decryptPII(oldCipher, STORE_A), SAMPLE);
    assert.equal(derivedKeyCacheSize(), 2);
    assert.equal(decryptPII(oldCipher, STORE_A), SAMPLE);
    assert.equal(derivedKeyCacheSize(), 2);

    encryptPII("bea@example.com", STORE_A);
    assert.equal(derivedKeyCacheSize(), 2);
  });

  it("returns null when both salts are set and both fail authentication", () => {
    const cipher = encryptPiiWithSalt(SAMPLE, STORE_A, UNRELATED);
    assert.ok(cipher);
    process.env.ENCRYPTION_SALT = CURRENT;
    process.env.ENCRYPTION_SALT_PREVIOUS = PREVIOUS;
    resetDecryptionFailureCount();

    const warns = captureWarns(() => {
      assert.equal(decryptPII(cipher, STORE_A), null);
    });

    assert.equal(decryptionFailureCount(), 1);
    assert.equal(warns.length, 1);
    assert.equal(warns[0], "[crypto] decrypt-auth-failed");
    assert.equal(warns[0].includes(SAMPLE), false);
    assert.equal(warns[0].includes(cipher), false);
  });

  it("rethrows decrypt errors that are not GCM authentication failures", () => {
    const cipher = encryptPII(SAMPLE, STORE_A);
    assert.ok(cipher);
    const parts = cipher.split(":");
    parts[2] = "abc";
    process.env.ENCRYPTION_SALT_PREVIOUS = PREVIOUS;
    assert.throws(() => decryptPII(parts.join(":"), STORE_A), TypeError);
    assert.equal(decryptionFailureCount(), 0);
  });

  it("returns null for a tampered auth tag", () => {
    const cipher = encryptPII(SAMPLE, STORE_A);
    assert.ok(cipher);
    const parts = cipher.split(":");
    parts[1] = (parts[1].startsWith("a") ? "b" : "a") + parts[1].slice(1);
    const tampered = parts.join(":");
    resetDecryptionFailureCount();

    const warns = captureWarns(() => {
      assert.equal(decryptPII(tampered, STORE_A), null);
    });

    assert.equal(decryptionFailureCount(), 1);
    assert.equal(warns[0], "[crypto] decrypt-auth-failed");
    assert.equal(warns.some((line) => line.includes(SAMPLE) || line.includes(tampered)), false);
  });

  it("refuses to encrypt or decrypt in development when the salt is missing", () => {
    const cipher = encryptPiiWithSalt(SAMPLE, STORE_A, CURRENT);
    assert.ok(cipher);
    process.env.NODE_ENV = "development";
    delete process.env.ENCRYPTION_SALT;
    delete process.env.ENCRYPTION_SALT_PREVIOUS;

    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args.map((arg) => String(arg)).join(" "));
    };
    try {
      assert.equal(encryptPII(SAMPLE, STORE_A), null);
      assert.equal(decryptPII(cipher, STORE_A), null);
    } finally {
      console.error = original;
    }

    assert.equal(errors.some((line) => line.includes(SAMPLE) || line.includes(cipher)), false);
    assert.equal(decryptPII("plain-legacy-value", STORE_A), "plain-legacy-value");
  });

  it("refuses production startup and encrypt when ENCRYPTION_SALT is missing", () => {
    const cipher = encryptPII(SAMPLE, STORE_A);
    assert.ok(cipher);
    process.env.NODE_ENV = "production";
    delete process.env.ENCRYPTION_SALT;

    assert.throws(
      () => assertEncryptionReady(),
      /ENCRYPTION_SALT is required in production/,
    );

    let thrown: unknown;
    try {
      encryptPII(SAMPLE, STORE_A);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof Error);
    assert.match(thrown.message, /ENCRYPTION_SALT is required in production/);
    assert.equal(thrown.message.includes(SAMPLE), false);
    assert.throws(
      () => decryptPII(cipher, STORE_A),
      /ENCRYPTION_SALT is required in production/,
    );
    assert.equal(decryptPII("plain-legacy-value", STORE_A), "plain-legacy-value");
  });

  it("does not decrypt with the wrong salt alone", () => {
    const cipher = encryptPiiWithSalt(SAMPLE, STORE_A, CURRENT);
    assert.ok(cipher);
    assert.equal(decryptPiiWithSalt(cipher, STORE_A, PREVIOUS), null);
    assert.equal(decryptPiiWithSalt(cipher, STORE_A, CURRENT), SAMPLE);
  });
});

describe(".replit", () => {
  it("does not assign ENCRYPTION_SALT", () => {
    const text = readFileSync(".replit", "utf8");
    const assigned = text.split(/\r?\n/).some((line) => /^\s*ENCRYPTION_SALT\s*=/.test(line));
    if (assigned) {
      throw new Error(".replit assigns ENCRYPTION_SALT. Remove the line. Value redacted.");
    }
    assert.equal(text.includes("[userenv.shared]"), true);
    assert.equal(text.includes("HOST_URL"), true);
    assert.equal(text.includes("SHOPIFY_APP_HANDLE"), true);
  });
});
