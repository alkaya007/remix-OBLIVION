export interface EncryptedCredentialsEnvelope {
  version: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-256-GCM';
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface BackupApiKeysVault {
  exportedAt: string;
  sessionAccessPin?: string;
  customApiKeys?: string[];
  serverPoolLabels?: string[];
}

const PBKDF2_ITERATIONS = 210_000;
let inMemoryRestoredCustomKeys: string[] = [];

export function getInMemoryBackupKeys(): string[] {
  return [...inMemoryRestoredCustomKeys];
}

export function setInMemoryBackupKeys(keys: string[]): void {
  inMemoryRestoredCustomKeys = keys
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function assertWebCryptoAvailable(): SubtleCrypto {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    throw new Error('Tarayıcı şifreleme API (Web Crypto) desteği bulunamadı.');
  }
  return window.crypto.subtle;
}

async function deriveAesGcmKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  const subtle = assertWebCryptoAvailable();
  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    {
      name: 'AES-GCM',
      length: 256
    },
    false,
    usage
  );
}

export async function encryptApiKeysVault(
  vault: BackupApiKeysVault,
  password: string
): Promise<EncryptedCredentialsEnvelope> {
  const cleanPassword = password;
  if (!cleanPassword || cleanPassword.length < 6) {
    throw new Error('Şifreleme parolası en az 6 karakter olmalıdır.');
  }

  const subtle = assertWebCryptoAvailable();
  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesGcmKey(cleanPassword, salt, PBKDF2_ITERATIONS, ['encrypt']);

  const plaintextBytes = new TextEncoder().encode(JSON.stringify(vault));
  const encryptedBuffer = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv)
    },
    key,
    plaintextBytes
  );

  return {
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-256-GCM',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer))
  };
}

export function isEncryptedCredentialsEnvelope(
  value: unknown
): value is EncryptedCredentialsEnvelope {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Record<string, unknown>;
  return (
    raw.version === 1 &&
    raw.kdf === 'PBKDF2-SHA256' &&
    raw.cipher === 'AES-256-GCM' &&
    typeof raw.iterations === 'number' &&
    raw.iterations >= 100_000 &&
    raw.iterations <= 2_000_000 &&
    typeof raw.salt === 'string' &&
    typeof raw.iv === 'string' &&
    typeof raw.ciphertext === 'string'
  );
}

export async function decryptApiKeysVault(
  envelope: EncryptedCredentialsEnvelope,
  password: string
): Promise<BackupApiKeysVault> {
  if (!password) {
    throw new Error('Şifreli anahtar bölümünü açmak için parola girin.');
  }

  const subtle = assertWebCryptoAvailable();
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);

  const key = await deriveAesGcmKey(password, salt, envelope.iterations, ['decrypt']);

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv)
      },
      key,
      toArrayBuffer(ciphertext)
    );
  } catch {
    throw new Error('Parola hatalı veya şifreli anahtar verisi bozulmuş.');
  }

  const decodedText = new TextDecoder().decode(decryptedBuffer);
  const parsed = JSON.parse(decodedText) as BackupApiKeysVault;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Şifreli anahtar verisi çözümlenemedi.');
  }
  return parsed;
}
