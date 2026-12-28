import { type Address, encodeAbiParameters, type Hex, keccak256, toHex } from "viem";

// 256 unambiguous lowercase words (8 bits per word) paired with 1 hex byte (8 bits) ->
// 16 human-readable tokens = exact 256-bit post-quantum entropy (zero entropy reduction!).
const WORDLIST_256 = [
  "able",
  "acid",
  "acme",
  "aged",
  "ally",
  "alto",
  "amid",
  "ammo",
  "apex",
  "arch",
  "area",
  "arid",
  "army",
  "atom",
  "aunt",
  "auto",
  "avid",
  "axis",
  "back",
  "bail",
  "bake",
  "bald",
  "band",
  "bank",
  "bark",
  "barn",
  "base",
  "bash",
  "bass",
  "bath",
  "beam",
  "bean",
  "bear",
  "beat",
  "beef",
  "bell",
  "belt",
  "bend",
  "beta",
  "bias",
  "bike",
  "bind",
  "bird",
  "bite",
  "blue",
  "blur",
  "boar",
  "boat",
  "body",
  "bold",
  "bolt",
  "bond",
  "bone",
  "book",
  "boom",
  "boot",
  "bore",
  "born",
  "boss",
  "both",
  "bowl",
  "brim",
  "brow",
  "bulk",
  "bull",
  "bump",
  "burn",
  "bush",
  "busy",
  "byte",
  "cafe",
  "cage",
  "cake",
  "calf",
  "call",
  "calm",
  "camp",
  "cane",
  "cape",
  "card",
  "care",
  "cart",
  "case",
  "cash",
  "cast",
  "cave",
  "cell",
  "chat",
  "chef",
  "chin",
  "chip",
  "chop",
  "cite",
  "city",
  "clad",
  "clam",
  "clap",
  "claw",
  "clay",
  "clip",
  "clod",
  "club",
  "clue",
  "coal",
  "coat",
  "code",
  "coil",
  "coin",
  "cold",
  "colt",
  "comb",
  "come",
  "cone",
  "cook",
  "cool",
  "cope",
  "copy",
  "cord",
  "core",
  "cork",
  "corn",
  "cost",
  "cozy",
  "crab",
  "crew",
  "crib",
  "crop",
  "crow",
  "cube",
  "cult",
  "curb",
  "cure",
  "curl",
  "cusp",
  "cute",
  "cyan",
  "daft",
  "dale",
  "dame",
  "damp",
  "dare",
  "dark",
  "dart",
  "dash",
  "data",
  "date",
  "dawn",
  "days",
  "dead",
  "deaf",
  "deal",
  "dean",
  "dear",
  "debt",
  "deck",
  "deed",
  "deep",
  "deer",
  "deft",
  "defy",
  "deli",
  "demo",
  "dent",
  "deny",
  "desk",
  "dial",
  "dice",
  "diet",
  "dime",
  "dine",
  "dire",
  "dirt",
  "disc",
  "dish",
  "disk",
  "dive",
  "dock",
  "does",
  "dole",
  "doll",
  "dome",
  "done",
  "doom",
  "door",
  "dope",
  "dork",
  "dose",
  "dote",
  "dove",
  "down",
  "doze",
  "drab",
  "drag",
  "draw",
  "drew",
  "drip",
  "drop",
  "drug",
  "drum",
  "dual",
  "duck",
  "duct",
  "dude",
  "duel",
  "duet",
  "duke",
  "dull",
  "dune",
  "dunk",
  "dusk",
  "dust",
  "duty",
  "dyed",
  "each",
  "earl",
  "earn",
  "ease",
  "east",
  "easy",
  "eave",
  "echo",
  "edge",
  "edit",
  "eggy",
  "else",
  "emit",
  "envy",
  "epic",
  "ergo",
  "etch",
  "even",
  "ever",
  "evil",
  "exam",
  "exec",
  "exit",
  "expo",
  "eyed",
  "face",
  "fact",
  "fade",
  "fail",
  "fair",
  "fake",
  "fall",
  "fame",
  "fang",
  "fare",
  "farm",
  "fast",
  "fate",
  "fawn",
  "faze",
  "fear",
  "feat",
  "feed",
] as const;

const WORD_INDEX = new Map<string, number>(WORDLIST_256.map((w, i) => [w, i]));

export interface GeneratedSecret {
  secretHex: Hex; // 32 bytes (256-bit)
  vaultHash: Hex; // keccak256(secretHex)
  tokens: string[]; // 16 bijective tokens (e.g. "able-4f") encoding exact 256 bits
  phrase: string; // space-separated 16 tokens
}

/**
 * Generates a fresh 256-bit cryptographically random Secret S with full 128-bit post-quantum Grover security.
 */
export function generateSecret256(): GeneratedSecret {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const secretHex = toHex(bytes);
  const vaultHash = computeVaultHash(secretHex);
  const tokens = encodeSecretToTokens(bytes);
  return {
    secretHex,
    vaultHash,
    tokens,
    phrase: tokens.join(" "),
  };
}

export const ZERO_VAULT_HASH =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as const;

export function computeVaultHash(secretHex: Hex): Hex {
  return keccak256(secretHex);
}

/**
 * Verifies locally that keccak256(secretHex) matches a non-zero on-chain bytes32 vaultHash
 * before broadcasting exit or rescue transactions.
 */
export function matchesVaultHash(secretHex: Hex, expectedVaultHash?: string | null): boolean {
  if (!expectedVaultHash) return false;
  const normalized = expectedVaultHash.trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(normalized) || normalized === ZERO_VAULT_HASH) return false;
  return computeVaultHash(secretHex).toLowerCase() === normalized;
}

/**
 * Exact match for PulseToken.computeRescueCommit(oldAddr, newAddr, secretS):
 * keccak256(abi.encode(oldAddr, newAddr, secretS))
 */
export function computeRescueCommit(oldAddr: Address, newAddr: Address, secretHex: Hex): Hex {
  const encoded = encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "bytes32" }],
    [oldAddr, newAddr, secretHex],
  );
  return keccak256(encoded);
}

export function encodeSecretToTokens(bytes: Uint8Array): string[] {
  if (bytes.length !== 32) throw new Error("Secret must be exactly 32 bytes (256 bits)");
  const tokens: string[] = [];
  for (let i = 0; i < 32; i += 2) {
    const word = WORDLIST_256[bytes[i] ?? 0] ?? "able";
    const suffix = (bytes[i + 1] ?? 0).toString(16).padStart(2, "0");
    tokens.push(`${word}-${suffix}`);
  }
  return tokens;
}

/**
 * Accepts EITHER the 16-token recovery phrase, raw 64-hex-char bytes32 (0x...), OR a pasted
 * Pulse256 .txt backup block (extracting the phrase/secret line, never the public vault hash).
 */
export function parseSecretInput(raw: string): Hex {
  let candidate = raw.trim();
  // If user pasted the full .txt backup text, extract the actual phrase or secret line (never vault hash)
  if (/[\r\n]/.test(candidate)) {
    const phraseMatch = candidate.match(/16-TOKEN(?:\s+RECOVERY)?\s+PHRASE:\s*(.+)/i);
    const hexMatch = candidate.match(
      /SECRET(?:\s+S)?(?:\s*\(bytes32\)|\s+HEX)?:\s*(0x[0-9a-f]{64})/i,
    );
    if (phraseMatch?.[1]) {
      candidate = phraseMatch[1].trim();
    } else if (hexMatch?.[1]) {
      candidate = hexMatch[1].trim();
    }
  }

  const trimmed = candidate.trim().toLowerCase();
  if (/^0x[0-9a-f]{64}$/.test(trimmed)) {
    return trimmed as Hex;
  }
  if (/^[0-9a-f]{64}$/.test(trimmed)) {
    return `0x${trimmed}` as Hex;
  }

  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length !== 16) {
    throw new Error("Paste your 16-word recovery phrase (or 64-char 0x secret hex).");
  }

  const bytes = new Uint8Array(32);
  for (let i = 0; i < 16; i++) {
    const token = parts[i] ?? "";
    const [word, hexByte] = token.split("-");
    if (!word || !hexByte || !/^[0-9a-f]{2}$/.test(hexByte)) {
      throw new Error(`Invalid recovery token #${i + 1}: "${token}"`);
    }
    const wordIdx = WORD_INDEX.get(word);
    if (wordIdx === undefined) {
      throw new Error(`Unknown recovery word #${i + 1}: "${word}"`);
    }
    bytes[i * 2] = wordIdx;
    bytes[i * 2 + 1] = Number.parseInt(hexByte, 16);
  }

  return toHex(bytes);
}

const BACKUP_STORAGE_KEY = "pulse256:encrypted-backups:v1";

export interface EncryptedBackupRecord {
  address: string;
  vaultHash: string;
  credentialId: string;
  ivBase64: string;
  ciphertextBase64: string;
  createdAt: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] ?? 0);
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const buf = new ArrayBuffer(s.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const norm = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  return base64ToBytes(norm + pad);
}

function buildPrfSalt(address: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(`pulse256-prf-vault:${address.toLowerCase()}`);
  const buf = new ArrayBuffer(encoded.byteLength);
  const out = new Uint8Array(buf);
  out.set(encoded);
  return out;
}

function isUserCancelledError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "NotAllowedError" || err.name === "AbortError";
}

/**
 * Encrypts Secret S using WebAuthn Passkey PRF -> AES-256-GCM in local browser vault.
 * Supports both single-step create() PRF evaluation and WebAuthn Level 3 two-step
 * create() -> { prf: { enabled: true } } + follow-up get() evaluation (Safari/iOS/macOS/Windows Hello).
 */
export async function backupSecretWithPasskeyPrf(params: {
  address: string;
  secretHex: Hex;
  vaultHash: Hex;
}): Promise<{ ok: boolean; prfSupported: boolean; cancelled?: boolean; message: string }> {
  if (typeof window === "undefined" || !window.PublicKeyCredential || !navigator.credentials) {
    return {
      ok: false,
      prfSupported: false,
      cancelled: false,
      message: "WebAuthn unavailable in this browser; save your 16-token recovery phrase offline.",
    };
  }

  try {
    const salt = buildPrfSalt(params.address);
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: { name: "Pulse256 Secret Vault", id: window.location.hostname },
        user: {
          id: new TextEncoder().encode(params.address.toLowerCase().slice(0, 32)),
          name: params.address.slice(0, 10),
          displayName: `Pulse256 Vault ${params.address.slice(0, 6)}`,
        },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;

    if (!cred) {
      return {
        ok: false,
        prfSupported: true,
        cancelled: true,
        message: "Passkey creation cancelled. Complete Passkey PRF backup to proceed.",
      };
    }

    const ext = cred.getClientExtensionResults() as {
      prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } };
    };
    let prfBytes = ext?.prf?.results?.first;

    // Standard WebAuthn Level 3 two-step flow: create() enables PRF, follow-up get() evaluates it
    if (!prfBytes && ext?.prf?.enabled) {
      const assertCred = (await navigator.credentials.get({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rpId: window.location.hostname,
          allowCredentials: [{ id: cred.rawId, type: "public-key" }],
          userVerification: "preferred",
          extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
        },
      })) as PublicKeyCredential | null;
      if (!assertCred) {
        return {
          ok: false,
          prfSupported: true,
          cancelled: true,
          message: "Passkey PRF evaluation cancelled. Complete Passkey backup to proceed.",
        };
      }
      const assertExt = assertCred.getClientExtensionResults() as {
        prf?: { results?: { first?: ArrayBuffer } };
      };
      prfBytes = assertExt?.prf?.results?.first;
    }

    if (!prfBytes) {
      return {
        ok: false,
        prfSupported: false,
        cancelled: false,
        message:
          "Device authenticator does not support WebAuthn PRF. Your 16-token offline recovery phrase is required and will be your sole backup.",
      };
    }

    const aesKey = await crypto.subtle.importKey(
      "raw",
      await crypto.subtle.digest("SHA-256", prfBytes),
      { name: "AES-GCM" },
      false,
      ["encrypt"],
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(params.secretHex);
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, plaintext),
    );

    const existing: EncryptedBackupRecord[] = JSON.parse(
      localStorage.getItem(BACKUP_STORAGE_KEY) || "[]",
    );
    const filtered = existing.filter((r) => r.vaultHash !== params.vaultHash);
    filtered.push({
      address: params.address.toLowerCase(),
      vaultHash: params.vaultHash,
      credentialId: cred.id,
      ivBase64: bytesToBase64(iv),
      ciphertextBase64: bytesToBase64(ciphertext),
      createdAt: Date.now(),
    });
    localStorage.setItem(BACKUP_STORAGE_KEY, JSON.stringify(filtered));

    return {
      ok: true,
      prfSupported: true,
      cancelled: false,
      message: "Secret S encrypted with Passkey PRF and sealed in local vault.",
    };
  } catch (err) {
    const cancelled = isUserCancelledError(err);
    return {
      ok: false,
      prfSupported: cancelled,
      cancelled,
      message: cancelled
        ? "Passkey PRF prompt was cancelled. Retry Passkey backup before continuing."
        : err instanceof Error
          ? `Passkey PRF unavailable (${err.message}); offline recovery phrase remains required.`
          : "Passkey PRF unavailable; offline recovery phrase remains required.",
    };
  }
}

/**
 * Decrypts and verifies Secret S from the local Passkey PRF AES-GCM vault for exit or Quantum Rescue.
 */
export async function restoreSecretWithPasskeyPrf(params: {
  address: string;
  vaultHash?: Hex;
}): Promise<{ ok: boolean; secretHex?: Hex; vaultHash?: Hex; message: string }> {
  if (typeof window === "undefined" || !window.PublicKeyCredential || !navigator.credentials) {
    return { ok: false, message: "WebAuthn unavailable in this browser." };
  }

  const backups = listEncryptedBackupsForAddress(params.address);
  const record = params.vaultHash
    ? backups.find((b) => b.vaultHash.toLowerCase() === params.vaultHash?.toLowerCase())
    : backups.sort((a, b) => b.createdAt - a.createdAt)[0];

  if (!record) {
    return {
      ok: false,
      message: "No local Passkey PRF vault record found for this wallet/vault hash.",
    };
  }

  try {
    const salt = buildPrfSalt(record.address);
    const assertCred = (await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: window.location.hostname,
        allowCredentials: [
          {
            id: base64UrlToBytes(record.credentialId),
            type: "public-key",
          },
        ],
        userVerification: "preferred",
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;

    if (!assertCred) {
      return { ok: false, message: "Passkey vault unlock cancelled." };
    }

    const ext = assertCred.getClientExtensionResults() as {
      prf?: { results?: { first?: ArrayBuffer } };
    };
    const prfBytes = ext?.prf?.results?.first;
    if (!prfBytes) {
      return { ok: false, message: "Authenticator did not return PRF secret output." };
    }

    const aesKey = await crypto.subtle.importKey(
      "raw",
      await crypto.subtle.digest("SHA-256", prfBytes),
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    const iv = base64ToBytes(record.ivBase64);
    const ciphertext = base64ToBytes(record.ciphertextBase64);
    const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ciphertext);
    const secretHex = new TextDecoder().decode(plainBuf).trim().toLowerCase();

    if (!/^0x[0-9a-f]{64}$/.test(secretHex)) {
      return { ok: false, message: "Decrypted vault payload is not a valid 256-bit Secret S." };
    }
    if (!matchesVaultHash(secretHex as Hex, record.vaultHash)) {
      return { ok: false, message: "Decrypted Secret S failed Keccak-256 vaultHash verification." };
    }

    return {
      ok: true,
      secretHex: secretHex as Hex,
      vaultHash: record.vaultHash as Hex,
      message: "Secret S decrypted and verified from Passkey PRF vault.",
    };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? `Failed to decrypt Passkey vault (${err.message}).`
          : "Failed to decrypt Passkey vault.",
    };
  }
}

export function getEncryptedBackupCount(address?: string): number {
  return listEncryptedBackupsForAddress(address).length;
}

export function listEncryptedBackupsForAddress(address?: string): EncryptedBackupRecord[] {
  if (typeof window === "undefined" || !address) return [];
  try {
    const list: EncryptedBackupRecord[] = JSON.parse(
      localStorage.getItem(BACKUP_STORAGE_KEY) || "[]",
    );
    return list.filter((r) => r.address === address.toLowerCase());
  } catch {
    return [];
  }
}
