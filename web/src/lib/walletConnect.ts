import UniversalProvider from "@walletconnect/universal-provider";
import QRCode from "qrcode";
import {
  parseWalletConnectSessionAccount,
  resolveWalletConnectNextChainId,
  shouldResetAccountOnChange,
  type WalletProvider,
} from "./connectors";

// Standard public WalletConnect relay project ID used by Thirdweb SDK when no custom ID is provided.
const DEFAULT_WC_PROJECT_ID = "08c4b07e3ad25f1a27c14a4e8cecb6f0";

const PULSE256_WC_METADATA = {
  name: "Pulse256",
  url: "https://pulse256.xyz",
  description: "Post-quantum hash-locked currency on Base",
  icons: ["https://pulse256.xyz/icon-512.png"],
};

const WC_METHODS = [
  "eth_sendTransaction",
  "eth_signTransaction",
  "eth_sign",
  "personal_sign",
  "eth_signTypedData",
  "eth_signTypedData_v4",
  "wallet_switchEthereumChain",
  "wallet_addEthereumChain",
];

let cachedProvider: UniversalProvider | null = null;
let cachedProjectId = "";

function getPrimaryRpcUrl(rpcUrl: string): string {
  return rpcUrl.split(",")[0]?.trim() || rpcUrl;
}

function parseWcChainId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("eip155:")) {
    const n = Number.parseInt(trimmed.slice("eip155:".length), 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  const n = trimmed.startsWith("0x") ? Number.parseInt(trimmed, 16) : Number.parseInt(trimmed, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function getUniversalProvider(projectId?: string): Promise<UniversalProvider> {
  const effectiveProjectId = projectId?.trim() || DEFAULT_WC_PROJECT_ID;
  if (cachedProvider && cachedProjectId === effectiveProjectId) {
    return cachedProvider;
  }
  const provider = await UniversalProvider.init({
    projectId: effectiveProjectId,
    metadata: PULSE256_WC_METADATA,
  });
  cachedProvider = provider;
  cachedProjectId = effectiveProjectId;
  return provider;
}

function hasApprovedChain(wcProvider: UniversalProvider, chainId: number): boolean {
  const accounts = wcProvider.session?.namespaces?.eip155?.accounts ?? [];
  return accounts.some((entry) => entry.startsWith(`eip155:${chainId}:`));
}

function createWalletConnectEip1193Provider(params: {
  wcProvider: UniversalProvider;
  targetChainId: number;
  initialChainId: number;
  initialAddress: string;
  rpcUrl: string;
}): WalletProvider {
  const { wcProvider, targetChainId, rpcUrl } = params;
  const primaryRpcUrl = getPrimaryRpcUrl(rpcUrl);
  let currentChainId = params.initialChainId;
  let currentAddress: string | null = params.initialAddress;
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const emit = (event: string, payload: unknown) => {
    const set = listeners.get(event);
    if (!set) return;
    for (const cb of set) cb(payload);
  };

  const syncDefaultChain = (nextId: number) => {
    currentChainId = nextId;
    wcProvider.setDefaultChain(
      `eip155:${nextId}`,
      nextId === targetChainId ? primaryRpcUrl : undefined,
    );
  };

  syncDefaultChain(currentChainId);

  let cleaned = false;
  const cleanupSubscriptions = () => {
    if (cleaned) return;
    cleaned = true;
    wcProvider.removeListener("accountsChanged", onAccountsChanged);
    wcProvider.removeListener("chainChanged", onChainChanged);
    wcProvider.removeListener("session_update", onSessionUpdate);
    wcProvider.removeListener("disconnect", onDisconnect);
    wcProvider.removeListener("session_delete", onDisconnect);
  };

  const onAccountsChanged = (accounts: unknown) => {
    const list = Array.isArray(accounts)
      ? accounts
          .map((item) =>
            typeof item === "string" ? (item.includes(":") ? item.split(":")[2] : item) : null,
          )
          .filter((addr): addr is string => Boolean(addr))
      : [];
    const nextAddr = list[0] ?? null;
    // UniversalProvider re-emits accountsChanged on every setDefaultChain(); drop no-op repeats.
    if (!shouldResetAccountOnChange(currentAddress, nextAddr)) return;
    currentAddress = nextAddr;
    emit("accountsChanged", list);
  };

  const onChainChanged = (rawChain: unknown) => {
    const resolved = resolveWalletConnectNextChainId({
      reportedChainId: parseWcChainId(rawChain),
      targetChainId,
      approvedAccounts: wcProvider.session?.namespaces?.eip155?.accounts,
    });
    if (resolved === null || resolved === currentChainId) return;
    currentChainId = resolved;
    emit("chainChanged", `0x${resolved.toString(16)}`);
  };

  const onSessionUpdate = () => {
    if (currentChainId !== targetChainId && hasApprovedChain(wcProvider, targetChainId)) {
      syncDefaultChain(targetChainId);
      emit("chainChanged", `0x${targetChainId.toString(16)}`);
    }
  };

  const onDisconnect = () => {
    cleanupSubscriptions();
    if (cachedProvider === wcProvider) cachedProvider = null;
    emit("disconnect", undefined);
  };

  wcProvider.on("accountsChanged", onAccountsChanged);
  wcProvider.on("chainChanged", onChainChanged);
  wcProvider.on("session_update", onSessionUpdate);
  wcProvider.on("disconnect", onDisconnect);
  wcProvider.on("session_delete", onDisconnect);

  return {
    on(event: string, cb: (...args: unknown[]) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
    },
    removeListener(event: string, cb: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(cb);
    },
    async disconnect() {
      cleanupSubscriptions();
      try {
        if (wcProvider.session) {
          await wcProvider.disconnect();
        }
      } finally {
        if (cachedProvider === wcProvider) cachedProvider = null;
        emit("disconnect", undefined);
      }
    },
    async request(args: { method: string; params?: unknown }) {
      const method = args.method;
      const reqParams = Array.isArray(args.params) ? args.params : [];

      switch (method) {
        case "eth_accounts":
        case "eth_requestAccounts": {
          const parsed = parseWalletConnectSessionAccount(
            wcProvider.session?.namespaces?.eip155?.accounts,
            currentChainId,
          );
          return parsed ? [parsed.address] : [];
        }
        case "eth_chainId": {
          return `0x${currentChainId.toString(16)}`;
        }
        case "wallet_switchEthereumChain": {
          const targetHex = (reqParams[0] as { chainId?: string } | undefined)?.chainId;
          const nextId = parseWcChainId(targetHex) ?? targetChainId;
          if (!hasApprovedChain(wcProvider, nextId)) {
            await wcProvider.request(
              {
                method: "wallet_switchEthereumChain",
                params: [{ chainId: `0x${nextId.toString(16)}` }],
              },
              `eip155:${currentChainId}`,
            );
          }
          syncDefaultChain(nextId);
          emit("chainChanged", `0x${nextId.toString(16)}`);
          return null;
        }
        case "wallet_addEthereumChain": {
          const res = await wcProvider.request(
            { method, params: reqParams },
            `eip155:${currentChainId}`,
          );
          const targetHex = (reqParams[0] as { chainId?: string } | undefined)?.chainId;
          const nextId = parseWcChainId(targetHex);
          if (nextId !== null && hasApprovedChain(wcProvider, nextId)) {
            syncDefaultChain(nextId);
            emit("chainChanged", `0x${nextId.toString(16)}`);
          }
          return res;
        }
        case "eth_sendTransaction":
        case "eth_signTransaction":
        case "eth_sign":
        case "personal_sign":
        case "eth_signTypedData":
        case "eth_signTypedData_v4": {
          return wcProvider.request({ method, params: reqParams }, `eip155:${currentChainId}`);
        }
        case "wallet_sendCalls":
        case "wallet_getCapabilities":
        case "wallet_getCallsStatus": {
          throw {
            code: -32601,
            message: "EIP-5792 batching not supported on WalletConnect session",
          };
        }
        default: {
          const res = await fetch(primaryRpcUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: reqParams }),
          });
          const json = (await res.json()) as {
            result?: unknown;
            error?: { code?: number; message?: string };
          };
          if (json.error) throw json.error;
          return json.result;
        }
      }
    },
  } as WalletProvider;
}

export async function connectWalletConnectSession(params: {
  projectId?: string;
  chainId: number;
  rpcUrl: string;
  onDisplayUri: (uri: string) => void;
}): Promise<{ provider: WalletProvider; address: string; chainId: number }> {
  const wcProvider = await getUniversalProvider(params.projectId);
  const primaryRpcUrl = getPrimaryRpcUrl(params.rpcUrl);

  if (wcProvider.session) {
    await wcProvider.disconnect().catch(() => undefined);
  }

  const chains = [`eip155:${params.chainId}`];
  const handleUri = (uri: string) => {
    params.onDisplayUri(uri);
  };

  wcProvider.on("display_uri", handleUri);
  try {
    await wcProvider.connect({
      optionalNamespaces: {
        eip155: {
          chains,
          methods: WC_METHODS,
          events: ["chainChanged", "accountsChanged"],
          rpcMap: {
            [params.chainId]: primaryRpcUrl,
          },
        },
      },
    });
  } finally {
    wcProvider.removeListener("display_uri", handleUri);
  }

  const parsed = parseWalletConnectSessionAccount(
    wcProvider.session?.namespaces?.eip155?.accounts,
    params.chainId,
  );
  if (!parsed) {
    throw new Error("No EVM accounts returned by WalletConnect wallet.");
  }

  const provider = createWalletConnectEip1193Provider({
    wcProvider,
    targetChainId: params.chainId,
    initialChainId: parsed.chainId,
    initialAddress: parsed.address,
    rpcUrl: params.rpcUrl,
  });
  return { provider, address: parsed.address, chainId: parsed.chainId };
}

export async function autoConnectWalletConnectSession(params: {
  projectId?: string;
  chainId: number;
  rpcUrl: string;
}): Promise<{ provider: WalletProvider; address: string; chainId: number } | null> {
  try {
    const wcProvider = await getUniversalProvider(params.projectId);
    if (!wcProvider.session) return null;
    const parsed = parseWalletConnectSessionAccount(
      wcProvider.session.namespaces?.eip155?.accounts,
      params.chainId,
    );
    if (!parsed) return null;
    const provider = createWalletConnectEip1193Provider({
      wcProvider,
      targetChainId: params.chainId,
      initialChainId: parsed.chainId,
      initialAddress: parsed.address,
      rpcUrl: params.rpcUrl,
    });
    return { provider, address: parsed.address, chainId: parsed.chainId };
  } catch {
    return null;
  }
}

export function abortWalletConnectPairing(): void {
  try {
    cachedProvider?.abortPairingAttempt();
  } catch {
    // Ignore abort errors when no pairing is active
  }
}

export async function renderWalletConnectQrDataUrl(uri: string): Promise<string> {
  return QRCode.toDataURL(uri, {
    width: 448,
    margin: 2,
    errorCorrectionLevel: "M",
    color: {
      dark: "#090b0a",
      light: "#eceeeb",
    },
  });
}
