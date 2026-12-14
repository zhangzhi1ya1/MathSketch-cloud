/** Server-only credential transport. The object store contains an RSA private
 * JWK, never a model API key. Model keys are decrypted only into process memory.
 * Callers must protect recipient creation with the private owner's boundary.
 */

export type ModelKeyStore = {
  put(key: string, value: string, options?: unknown): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
};
export type ModelSecretEnv = {
  MODEL_API_KEY?: string;
  OPENAI_API_KEY?: string;
  MODEL_API_KEY_ENCRYPTED?: string;
  MODEL_RSA_KEY_ID?: string;
  BUCKET?: ModelKeyStore;
};
export type ModelRecipient = { id: string; public_key_jwk: { kty: 'RSA'; n: string; e: string } };

export class ModelSecretError extends Error {
  code: string;
  constructor(code = 'MODEL_KEY_CONFIGURATION_FAILED', message = '模型密钥配置无法使用，请重新配置安全凭据。') {
    super(message);
    this.name = 'ModelSecretError';
    this.code = code;
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keyFormat = /^sk-[!-~]{4,1024}$/;
const base64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const base64url = /^[A-Za-z0-9_-]+$/;
const invalid = (): never => { throw new ModelSecretError(); };

function configured(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim());
}
function validateKey(value: string): string {
  if (!keyFormat.test(value)) invalid();
  return value;
}
function ciphertext(value: string): Uint8Array<ArrayBuffer> {
  if (value.length > 2048 || !base64.test(value)) invalid();
  const decoded = atob(value);
  // A 4096-bit RSA-OAEP ciphertext is exactly 512 bytes.
  if (decoded.length !== 512) invalid();
  return Uint8Array.from(decoded, c => c.charCodeAt(0));
}
function privateJwk(value: unknown): JsonWebKey {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const jwk = value as Record<string, unknown>;
  if (jwk.kty !== 'RSA') invalid();
  for (const name of ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi']) {
    if (typeof jwk[name] !== 'string' || !base64url.test(jwk[name] as string)) invalid();
  }
  if (jwk.alg !== undefined && jwk.alg !== 'RSA-OAEP-256') invalid();
  return jwk as JsonWebKey;
}

/** Resolves legacy direct bindings first. No upstream response or key material
 * is attached to errors, logged, or persisted by this module. */
export async function resolveModelKey(env: ModelSecretEnv): Promise<string | null> {
  try {
    if (configured(env.MODEL_API_KEY)) return validateKey(env.MODEL_API_KEY.trim());
    if (configured(env.OPENAI_API_KEY)) return validateKey(env.OPENAI_API_KEY.trim());
    const hasId = configured(env.MODEL_RSA_KEY_ID), hasCipher = configured(env.MODEL_API_KEY_ENCRYPTED);
    if (!hasId && !hasCipher) return null;
    if (!hasId || !hasCipher || !uuid.test(env.MODEL_RSA_KEY_ID!) || !env.BUCKET) invalid();
    const object = await env.BUCKET!.get(`model-keys/${env.MODEL_RSA_KEY_ID!.toLowerCase()}.json`);
    if (!object) invalid();
    const document = await object!.text();
    if (document.length > 20_000) invalid();
    const jwk = privateJwk(JSON.parse(document));
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);
    const clear = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, key, ciphertext(env.MODEL_API_KEY_ENCRYPTED!));
    return validateKey(new TextDecoder('utf-8', { fatal: true }).decode(clear));
  } catch {
    // Deliberately discard native/WebCrypto/storage error messages and causes.
    throw new ModelSecretError();
  }
}

/** Creates a public recipient once, before encrypted environment bindings exist.
 * R2 receives only the private JWK. The returned value contains public fields.
 */
export async function createModelRecipient(env: ModelSecretEnv): Promise<ModelRecipient> {
  if (configured(env.MODEL_RSA_KEY_ID) || configured(env.MODEL_API_KEY_ENCRYPTED)) {
    throw new ModelSecretError('MODEL_RECIPIENT_ALREADY_CONFIGURED', '模型安全接收器已配置，不允许重复创建。');
  }
  if (!env.BUCKET) throw new ModelSecretError();
  try {
    const pair = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
    const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const privateKey = await crypto.subtle.exportKey('jwk', pair.privateKey);
    if (publicKey.kty !== 'RSA' || !publicKey.n || !publicKey.e) invalid();
    const id = crypto.randomUUID();
    await env.BUCKET.put(`model-keys/${id}.json`, JSON.stringify(privateKey), {
      httpMetadata: { contentType: 'application/json' },
      customMetadata: { purpose: 'model-key-recipient-v1' },
    });
    return { id, public_key_jwk: { kty: 'RSA', n: publicKey.n!, e: publicKey.e! } };
  } catch {
    throw new ModelSecretError();
  }
}
