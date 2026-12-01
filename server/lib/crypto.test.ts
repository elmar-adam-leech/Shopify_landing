import { readFileSync } from "fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertEncryptionReady,
  clearDerivedKeyCache,
  decryptPII,
  decryptPiiWithSalt,
  derivedKeyCacheSize,
  encryptPII,
  encryptPiiWithSalt,
} from "./crypto";

const CURRENT = "fake-encryption-salt-current";
const PREVIOUS = "fake-encryption-salt-previous";
const SECRET = "fake-shopify-api-secret";
const STORE_A = "store-a";
const STORE_B = "store-b";
const SAMPLE = "ada@example.com";

beforeEach(() => {
  clearDerivedKeyCache();
  process.env.NODE_ENV = "test";
  process.env.ENCRYPTION_SALT = CURRENT;
  delete process.env.ENCRYPTION_SALT_PREVIOUS;
  process.env.SHOPIFY_API_SECRET = SECRET;
});

afterEach(() => {
  clearDerivedKeyCache();
  process.env.NODE_ENV = "test";
  delete process.env.ENCRYPTION_SALT;
  delete process.env.ENCRYPTION_SALT_PREVIOUS;
  delete process.env.SHOPIFY_API_SECRET;
});

describe("encryptPII / decryptPII", () => {
  it("round-trips a value with the current salt", () => {
    const cipher = encryptPII(SAMPLE, STORE_A);
    expect(cipher).toBeTruthy();
    expect(cipher).not.toBe(SAMPLE);
    expect(decryptPII(cipher, STORE_A)).toBe(SAMPLE);
  });

  it("returns legacy plaintext that is not iv:tag:ciphertext", () => {
    expect(decryptPII("plain-legacy-value", STORE_A)).toBe("plain-legacy-value");
    expect(decryptPII("", STORE_A)).toBe("");
    expect(decryptPII(null, STORE_A)).toBeNull();
  });

  it("isolates keys per store", () => {
    const cipher = encryptPII(SAMPLE, STORE_A);
    expect(decryptPII(cipher, STORE_B)).toBeNull();
    expect(decryptPII(cipher, STORE_A)).toBe(SAMPLE);
    expect(derivedKeyCacheSize()).toBe(2);
  });

  it("decrypts ciphertext from the previous salt and writes only with the current salt", () => {
    const oldCipher = encryptPiiWithSalt(SAMPLE, STORE_A, PREVIOUS);
    expect(oldCipher).toBeTruthy();

    process.env.ENCRYPTION_SALT = CURRENT;
    process.env.ENCRYPTION_SALT_PREVIOUS = PREVIOUS;
    expect(decryptPII(oldCipher, STORE_A)).toBe(SAMPLE);

    const fresh = encryptPII(SAMPLE, STORE_A);
    delete process.env.ENCRYPTION_SALT_PREVIOUS;
    process.env.ENCRYPTION_SALT = PREVIOUS;
    expect(decryptPII(fresh, STORE_A)).toBeNull();
    process.env.ENCRYPTION_SALT = CURRENT;
    expect(decryptPII(fresh, STORE_A)).toBe(SAMPLE);
  });

  it("caches derived keys so a second read does not grow the cache", () => {
    const oldCipher = encryptPiiWithSalt(SAMPLE, STORE_A, PREVIOUS);
    clearDerivedKeyCache();
    process.env.ENCRYPTION_SALT = CURRENT;
    process.env.ENCRYPTION_SALT_PREVIOUS = PREVIOUS;

    expect(decryptPII(oldCipher, STORE_A)).toBe(SAMPLE);
    expect(derivedKeyCacheSize()).toBe(2);

    expect(decryptPII(oldCipher, STORE_A)).toBe(SAMPLE);
    expect(derivedKeyCacheSize()).toBe(2);

    encryptPII("bea@example.com", STORE_A);
    expect(derivedKeyCacheSize()).toBe(2);
  });

  it("refuses production startup and encrypt when ENCRYPTION_SALT is missing", () => {
    const cipher = encryptPII(SAMPLE, STORE_A);
    process.env.NODE_ENV = "production";
    delete process.env.ENCRYPTION_SALT;

    expect(() => assertEncryptionReady()).toThrow(/ENCRYPTION_SALT is required in production/);

    try {
      encryptPII(SAMPLE, STORE_A);
      throw new Error("encrypt should have thrown");
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      expect(message).toMatch(/ENCRYPTION_SALT is required in production/);
      expect(message).not.toContain(SAMPLE);
    }

    expect(() => decryptPII(cipher, STORE_A)).toThrow(/ENCRYPTION_SALT is required in production/);
    expect(decryptPII("plain-legacy-value", STORE_A)).toBe("plain-legacy-value");
  });

  it("does not decrypt with the wrong salt alone", () => {
    const cipher = encryptPiiWithSalt(SAMPLE, STORE_A, CURRENT);
    expect(decryptPiiWithSalt(cipher, STORE_A, PREVIOUS)).toBeNull();
    expect(decryptPiiWithSalt(cipher, STORE_A, CURRENT)).toBe(SAMPLE);
  });
});

describe(".replit", () => {
  it("does not assign ENCRYPTION_SALT", () => {
    const text = readFileSync(".replit", "utf8");
    const assigned = text.split(/\r?\n/).some((line) => /^\s*ENCRYPTION_SALT\s*=/.test(line));
    if (assigned) {
      throw new Error(".replit assigns ENCRYPTION_SALT. Remove the line. Value redacted.");
    }
    expect(text).toContain("[userenv.shared]");
    expect(text).toContain("HOST_URL");
    expect(text).toContain("SHOPIFY_APP_HANDLE");
  });
});
