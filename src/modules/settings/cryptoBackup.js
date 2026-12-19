/**
 * Cifrado / descifrado de respaldos de Kubo usando Web Crypto API nativo
 * (AES-256-GCM + PBKDF2-SHA256 con 150.000 iteraciones). Cero dependencias externas.
 */

const BACKUP_FORMAT = 'kubo-backup';
const BACKUP_VERSION = 1;
const CIPHER = 'AES-256-GCM';
const KDF = 'PBKDF2-SHA256';
const DEFAULT_ITERATIONS = 150000;

/**
 * Convierte Uint8Array a Base64.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Convierte Base64 a Uint8Array.
 * @param {string} base64
 * @returns {Uint8Array}
 */
function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Deriva una clave AES-256-GCM a partir de una contraseña y salt usando PBKDF2-SHA256.
 * @param {string} password
 * @param {Uint8Array} salt
 * @param {number} iterations
 * @returns {Promise<CryptoKey>}
 */
async function deriveKey(password, salt, iterations) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Cifra un objeto JSON y devuelve un string JSON con el envelope cifrado.
 * @param {object} jsonObj
 * @param {string} password
 * @returns {Promise<string>}
 */
export async function encryptBackup(jsonObj, password) {
  if (!password || typeof password !== 'string' || password.length < 4) {
    throw new Error('La contraseña debe tener al menos 4 caracteres.');
  }

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, DEFAULT_ITERATIONS);

  const plaintext = new TextEncoder().encode(JSON.stringify(jsonObj));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );

  const envelope = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    cipher: CIPHER,
    kdf: KDF,
    iterations: DEFAULT_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };

  return JSON.stringify(envelope, null, 2);
}

/**
 * Descifra un envelope JSON de backup Kubo y devuelve el objeto original.
 * @param {string|object} envelopeStr
 * @param {string} password
 * @returns {Promise<object>}
 */
export async function decryptBackup(envelopeStr, password) {
  if (!password || typeof password !== 'string') {
    throw new Error('Ingresá la contraseña para descifrar el backup.');
  }

  let envelope;
  try {
    envelope = typeof envelopeStr === 'string' ? JSON.parse(envelopeStr) : envelopeStr;
  } catch {
    throw new Error('El archivo de backup no tiene un formato JSON válido.');
  }

  if (
    !envelope ||
    envelope.format !== BACKUP_FORMAT ||
    envelope.version !== BACKUP_VERSION ||
    envelope.cipher !== CIPHER ||
    !envelope.salt ||
    !envelope.iv ||
    !envelope.ciphertext
  ) {
    throw new Error('Formato de backup cifrado incompatible o dañado.');
  }

  const iterations = Number(envelope.iterations) || DEFAULT_ITERATIONS;
  let salt, iv, ciphertext;
  try {
    salt = base64ToBytes(envelope.salt);
    iv = base64ToBytes(envelope.iv);
    ciphertext = base64ToBytes(envelope.ciphertext);
  } catch {
    throw new Error('Los datos codificados del backup están corruptos.');
  }

  const key = await deriveKey(password, salt, iterations);

  let decrypted;
  try {
    decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext
    );
  } catch {
    throw new Error('Contraseña incorrecta o archivo modificado.');
  }

  const text = new TextDecoder().decode(decrypted);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('El contenido descifrado no es JSON válido.');
  }
}
