import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

/**
 * PII field names encrypted inside form_submissions.data.
 * Other JSON keys are stored as plaintext on purpose.
 */
export const PII_FIELD_NAMES = [
  "phone",
  "email",
  "first_name",
  "last_name",
  "firstName",
  "lastName",
  "name",
  "Phone",
  "Email",
  "Name",
] as const;

const ENCRYPTED_PII_PATTERN = /^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]+$/i;

const PRODUCTION_SALT_ERROR = "ENCRYPTION_SALT is required in production for PII encryption";

/**
 * Cache of scrypt outputs. The key includes the API secret because it is a KDF
 * input; entries are reused for the same salt and store so a dual-salt read
 * does not run scrypt twice for one salt.
 */
const derivedKeyCache = new Map<string, Buffer>();
let decryptionFailures = 0;

export function decryptionFailureCount(): number {
  return decryptionFailures;
}

export function resetDecryptionFailureCount(): void {
  decryptionFailures = 0;
}

function noteDecryptionFailure(): void {
  decryptionFailures += 1;
  console.warn("[crypto] decrypt-auth-failed");
}

function isGcmAuthFailure(error: unknown): boolean {
  return error instanceof Error && error.message === "Unsupported state or unable to authenticate data";
}

export function clearDerivedKeyCache(): void {
  derivedKeyCache.clear();
}

export function derivedKeyCacheSize(): number {
  return derivedKeyCache.size;
}

export function isEncryptedPiiValue(value: string): boolean {
  return ENCRYPTED_PII_PATTERN.test(value);
}

/** Startup gate used by server/index.ts. Throws only in production. */
export function assertEncryptionReady(): void {
  if (process.env.NODE_ENV === "production" && !process.env.ENCRYPTION_SALT) {
    throw new Error(PRODUCTION_SALT_ERROR);
  }
}

function requireCurrentSalt(): string {
  const salt = process.env.ENCRYPTION_SALT;
  if (salt) return salt;
  if (process.env.NODE_ENV === "production") {
    throw new Error(PRODUCTION_SALT_ERROR);
  }
  throw new Error("ENCRYPTION_SALT is not set");
}

/**
 * Derives a per-store AES key.
 * Key material is SHOPIFY_API_SECRET + storeId. The salt is the env salt
 * passed in (current or previous), never a random fallback.
 */
function deriveKey(storeId: string, salt: string): Buffer {
  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) {
    throw new Error("SHOPIFY_API_SECRET is required for encryption key derivation");
  }
  const cacheKey = `${salt.length}:${salt}\0${storeId.length}:${storeId}\0${secret.length}:${secret}`;
  const cached = derivedKeyCache.get(cacheKey);
  if (cached) return cached;

  const key = crypto.scryptSync(`${secret}:${storeId}`, salt, 32, SCRYPT_PARAMS);
  derivedKeyCache.set(cacheKey, key);
  return key;
}

export function encryptPiiWithSalt(plaintext: string, storeId: string, salt: string): string | null {
  if (!plaintext || !storeId || !salt) return null;
  try {
    const key = deriveKey(storeId, salt);
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    let encrypted = cipher.update(plaintext, "utf8", "hex");
    encrypted += cipher.final("hex");
    const authTag = cipher.getAuthTag();
    return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted}`;
  } catch {
    console.error("[crypto] Encryption failed");
    return null;
  }
}

/**
 * Decrypt with one salt.
 * Returns null only when GCM authentication fails (wrong salt or a bad tag).
 * Any other error is rethrown.
 */
export function decryptPiiWithSalt(ciphertext: string, storeId: string, salt: string): string | null {
  if (!ciphertext || !storeId || !salt || !isEncryptedPiiValue(ciphertext)) return null;
  const [ivHex, authTagHex, encrypted] = ciphertext.split(":");
  const key = deriveKey(storeId, salt);
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error("Invalid ciphertext encoding");
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(authTag);
  try {
    let decrypted = decipher.update(encrypted, "hex", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
  } catch (error) {
    if (isGcmAuthFailure(error)) return null;
    throw error;
  }
}

/**
 * Encrypts PII with ENCRYPTION_SALT only. ENCRYPTION_SALT_PREVIOUS is never
 * used for new writes. Missing salt in production throws. Otherwise this
 * returns null instead of the plaintext.
 */
export function encryptPII(plaintext: string | null | undefined, storeId: string): string | null {
  if (plaintext === null || plaintext === undefined || plaintext === "") {
    return plaintext as string | null;
  }

  if (!storeId) {
    console.warn("[crypto] Cannot encrypt without storeId, returning plaintext");
    return plaintext;
  }

  if (!process.env.ENCRYPTION_SALT) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(PRODUCTION_SALT_ERROR);
    }
    console.error("[crypto] Refusing to encrypt without ENCRYPTION_SALT");
    return null;
  }

  return encryptPiiWithSalt(plaintext, storeId, requireCurrentSalt());
}

/**
 * Decrypts PII. Tries ENCRYPTION_SALT, then ENCRYPTION_SALT_PREVIOUS only when
 * the current salt fails GCM authentication. Other decrypt errors propagate.
 * Values that are not iv:tag:ciphertext are returned unchanged.
 */
export function decryptPII(ciphertext: string | null | undefined, storeId: string): string | null {
  if (ciphertext === null || ciphertext === undefined || ciphertext === "") {
    return ciphertext as string | null;
  }

  if (!storeId) {
    console.warn("[crypto] Cannot decrypt without storeId, returning ciphertext");
    return ciphertext;
  }

  if (!isEncryptedPiiValue(ciphertext)) {
    return ciphertext;
  }

  if (!process.env.ENCRYPTION_SALT) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(PRODUCTION_SALT_ERROR);
    }
    console.error("[crypto] Refusing to decrypt without ENCRYPTION_SALT");
    return null;
  }

  const current = decryptPiiWithSalt(ciphertext, storeId, requireCurrentSalt());
  if (current !== null) return current;

  const previous = process.env.ENCRYPTION_SALT_PREVIOUS;
  if (previous && previous !== process.env.ENCRYPTION_SALT) {
    const old = decryptPiiWithSalt(ciphertext, storeId, previous);
    if (old !== null) return old;
  }

  noteDecryptionFailure();
  return null;
}

export function encryptPIIFields(
  data: Record<string, any>,
  storeId: string,
  fields: readonly string[] = PII_FIELD_NAMES,
): Record<string, any> {
  if (!storeId) return data;

  const result = { ...data };
  for (const field of fields) {
    if (result[field] && typeof result[field] === "string") {
      result[field] = encryptPII(result[field], storeId);
    }
  }
  return result;
}

export function decryptPIIFields(
  data: Record<string, any>,
  storeId: string,
  fields: readonly string[] = PII_FIELD_NAMES,
): Record<string, any> {
  if (!storeId) return data;

  const result = { ...data };
  for (const field of fields) {
    if (result[field] && typeof result[field] === "string") {
      result[field] = decryptPII(result[field], storeId);
    }
  }
  return result;
}
