import type { EIP1193Provider } from "viem";

export type WalletProvider = EIP1193Provider & {
  on?: (event: string, cb: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, cb: (...args: unknown[]) => void) => void;
  disconnect?: () => Promise<void>;
  isMetaMask?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  isPhantom?: boolean;
  isRainbow?: boolean;
  isBraveWallet?: boolean;
};

export interface DiscoveredWallet {
  id: string;
  name: string;
  provider: WalletProvider;
}

export interface Eip6963Announcement {
  info?: {
    uuid?: string;
    name?: string;
    rdns?: string;
  };
  provider?: WalletProvider;
}

export type EmbeddedAuthRequest =
  | { strategy: "passkey"; type?: "sign-in" | "sign-up" }
  | { strategy: "google" | "apple" }
  | { strategy: "email"; email: string; verificationCode: string };

export const EMBEDDED_CONNECTOR_ID = "thirdweb-in-app";
export const WALLETCONNECT_CONNECTOR_ID = "walletConnect";
export const INJECTED_CONNECTOR_ID = "injected";
export const CONNECTOR_STORAGE_KEY = "pulse256:connector";

export const THIRDWEB_EMBEDDED_ORIGIN = "https://embedded-wallet.thirdweb.com";

export function buildThirdwebOAuthPopupUrl(strategy: "google" | "apple", clientId: string): string {
  return `${THIRDWEB_EMBEDDED_ORIGIN}/api/2024-05-05/login/${strategy}?clientId=${encodeURIComponent(clientId)}`;
}

export function buildThirdwebExportUrl(clientId: string): string {
  return `${THIRDWEB_EMBEDDED_ORIGIN}/sdk/2022-08-12/embedded-wallet/export-private-key?clientId=${encodeURIComponent(clientId)}&theme=dark`;
}

/** Normalizes EIP-1193 hex quantities (e.g. "0x5af3107a4000") into bigint for Thirdweb tx builders. */
export function parseRpcQuantityBigInt(value: unknown): bigint | undefined {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return BigInt(Math.trunc(value));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    try {
      return BigInt(trimmed);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function detectInjectedWalletName(eth: WalletProvider): string {
  if (eth.isRabby) return "Rabby Wallet";
  if (eth.isPhantom) return "Phantom";
  if (eth.isRainbow) return "Rainbow";
  if (eth.isCoinbaseWallet) return "Coinbase Wallet";
  if (eth.isBraveWallet) return "Brave Wallet";
  if (eth.isMetaMask) return "MetaMask";
  return "Browser Wallet";
}

export function normalizeEip6963Announcement(
  detail: Eip6963Announcement | null | undefined,
): DiscoveredWallet | null {
  const name = detail?.info?.name?.trim();
  const provider = detail?.provider;
  if (!name || !provider || typeof provider.request !== "function") return null;
  const rdns = detail?.info?.rdns?.trim().toLowerCase();
  const id = rdns || `eip6963:${name.toLowerCase()}`;
  return { id, name, provider };
}

/** Stable deduplication by connector ID (rdns / normalized name) so picker rows never jump or duplicate. */
export function mergeDiscoveredWallet(
  existing: readonly DiscoveredWallet[],
  incoming: DiscoveredWallet,
): DiscoveredWallet[] {
  if (existing.some((w) => w.id === incoming.id)) {
    return existing as DiscoveredWallet[];
  }
  return [...existing, incoming];
}

/**
 * Returns EIP-6963 announced wallets when available, falling back to legacy window.ethereum
 * only when no EIP-6963 wallets announced (prevents duplicate MetaMask/Rabby rows).
 */
export function buildBrowserWalletList(
  eip6963Wallets: readonly DiscoveredWallet[],
  windowEthereum?: WalletProvider | null,
): DiscoveredWallet[] {
  if (eip6963Wallets.length > 0) return [...eip6963Wallets];
  if (windowEthereum && typeof windowEthereum.request === "function") {
    return [
      {
        id: INJECTED_CONNECTOR_ID,
        name: detectInjectedWalletName(windowEthereum),
        provider: windowEthereum,
      },
    ];
  }
  return [];
}

/** Always open our unified TUI picker so users can choose Passkey/Social/Email or installed browser wallets. */
export function resolveConnectAction(_browserWallets: readonly DiscoveredWallet[]): "open_picker" {
  return "open_picker";
}

export type SilentReconnectCandidate =
  | { kind: "embedded"; id: typeof EMBEDDED_CONNECTOR_ID }
  | { kind: "walletconnect"; id: typeof WALLETCONNECT_CONNECTOR_ID }
  | { kind: "browser"; id: string; provider: WalletProvider };

/**
 * Only silently reconnects when an explicit saved connector ID exists in localStorage.
 * Prevents zombie auto-reconnect after clicking [ DISCONNECT ] or unsolicited first-visit logins.
 */
export function resolveSilentReconnectCandidate(
  savedConnectorId: string | null,
  browserWallets: readonly DiscoveredWallet[],
): SilentReconnectCandidate | null {
  if (!savedConnectorId) return null;
  if (savedConnectorId === EMBEDDED_CONNECTOR_ID) {
    return { kind: "embedded", id: EMBEDDED_CONNECTOR_ID };
  }
  if (savedConnectorId === WALLETCONNECT_CONNECTOR_ID) {
    return { kind: "walletconnect", id: WALLETCONNECT_CONNECTOR_ID };
  }
  const match = browserWallets.find((w) => w.id === savedConnectorId);
  if (!match) return null;
  return { kind: "browser", id: match.id, provider: match.provider };
}

/** Returns true only when the active account genuinely changes (ignoring checksum casing). */
export function shouldResetAccountOnChange(
  currentAddress: string | null | undefined,
  nextAddress: string | null | undefined,
): boolean {
  const cur = currentAddress?.trim().toLowerCase() || null;
  const next = nextAddress?.trim().toLowerCase() || null;
  return cur !== next;
}

/**
 * Resolves the active chain for a WalletConnect v2 multi-chain session.
 * When targetChainId is already approved in the CAIP-25 session namespaces, ignores stray
 * non-target chainChanged events emitted by mobile wallets browsing another chain in their UI.
 */
export function resolveWalletConnectNextChainId(params: {
  reportedChainId: number | null;
  targetChainId: number;
  approvedAccounts: readonly string[] | undefined;
}): number | null {
  const { reportedChainId, targetChainId, approvedAccounts } = params;
  if (reportedChainId === null) return null;
  if (
    reportedChainId !== targetChainId &&
    approvedAccounts?.some((entry) => entry.startsWith(`eip155:${targetChainId}:`))
  ) {
    return targetChainId;
  }
  return reportedChainId;
}

/** Parses CAIP-10 WalletConnect accounts ("eip155:8453:0x..."), preferring preferredChainId. */
export function parseWalletConnectSessionAccount(
  accounts: readonly string[] | undefined,
  preferredChainId: number,
): { address: string; chainId: number } | null {
  if (!accounts || accounts.length === 0) return null;
  let fallback: { address: string; chainId: number } | null = null;
  for (const entry of accounts) {
    const parts = entry.split(":");
    if (parts.length !== 3 || parts[0] !== "eip155") continue;
    const parsedChainId = Number.parseInt(parts[1] ?? "", 10);
    const addr = parts[2]?.trim() ?? "";
    if (
      !Number.isInteger(parsedChainId) ||
      parsedChainId <= 0 ||
      !/^0x[0-9a-fA-F]{40}$/.test(addr)
    ) {
      continue;
    }
    if (parsedChainId === preferredChainId) {
      return { address: addr, chainId: parsedChainId };
    }
    if (!fallback) fallback = { address: addr, chainId: parsedChainId };
  }
  return fallback;
}

export function loadSavedConnectorId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CONNECTOR_STORAGE_KEY)?.trim();
    return raw || null;
  } catch {
    return null;
  }
}

export function saveConnectorId(id: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (id) window.localStorage.setItem(CONNECTOR_STORAGE_KEY, id);
    else window.localStorage.removeItem(CONNECTOR_STORAGE_KEY);
  } catch {
    // Ignore storage errors in private/restricted contexts
  }
}
