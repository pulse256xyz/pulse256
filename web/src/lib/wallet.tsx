import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Address,
  createWalletClient,
  custom,
  getAddress,
  type Hash,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import { pushToast } from "../components/Toast";
import {
  buildPreLaunchFallbackTelemetry,
  type EpochHistoryPoint,
  fetchMinerStatus,
  fetchTelemetry,
  fetchTelemetryHistory,
  type MinerApiStatus,
  type TelemetryData,
} from "./api";
import {
  buildBrowserWalletList,
  buildThirdwebOAuthPopupUrl,
  type DiscoveredWallet,
  type Eip6963Announcement,
  EMBEDDED_CONNECTOR_ID,
  type EmbeddedAuthRequest,
  loadSavedConnectorId,
  mergeDiscoveredWallet,
  normalizeEip6963Announcement,
  resolveConnectAction,
  resolveSilentReconnectCandidate,
  saveConnectorId,
  shouldResetAccountOnChange,
  WALLETCONNECT_CONNECTOR_ID,
  type WalletProvider,
} from "./connectors";
import {
  APP_CONFIG,
  awaitConfirmedReceipt,
  checkWalletRpcHealth,
  createBatchedRpcClient,
  getConfiguredChain,
  isDeployedAddress,
  parseChainId,
  switchProviderToChain,
  type WalletRpcHealth,
} from "./contracts";
import { createAsyncRaceGuard, formatUserError, resolveTelemetryFreshWindow } from "./format";
import {
  captureReferrerFromSearch,
  getActivePendingReferrer,
  loadStoredReferrer,
  saveStoredReferrer,
  shouldClearStoredReferrer,
} from "./referral";

declare global {
  interface Window {
    ethereum?: WalletProvider;
  }
}

type ThirdwebWalletModule = typeof import("./thirdwebWallet");
type WalletConnectModule = typeof import("./walletConnect");

let thirdwebModulePromise: Promise<ThirdwebWalletModule> | null = null;
let walletConnectModulePromise: Promise<WalletConnectModule> | null = null;

function loadThirdwebModule(): Promise<ThirdwebWalletModule> {
  if (!thirdwebModulePromise) {
    thirdwebModulePromise = import("./thirdwebWallet");
  }
  return thirdwebModulePromise;
}

function loadWalletConnectModule(): Promise<WalletConnectModule> {
  if (!walletConnectModulePromise) {
    walletConnectModulePromise = import("./walletConnect");
  }
  return walletConnectModulePromise;
}

export interface EmbeddedExportSession {
  iframeUrl: string;
  origin: string;
  authToken: string;
}

interface ProtocolContextValue {
  address: Address | null;
  ethBalanceWei: bigint | null;
  chainId: number | null;
  isWrongChain: boolean;
  isEmbeddedWallet: boolean;
  hasStoredEmbeddedPasskey: boolean;
  walletRpcHealth: WalletRpcHealth;
  connecting: boolean;
  switchingChain: boolean;
  walletError: string | null;
  clearWalletError: () => void;
  availableWallets: DiscoveredWallet[];
  connectModalOpen: boolean;
  closeConnectModal: () => void;
  connectWith: (connectorId: string) => Promise<void>;
  connectEmbedded: (auth: EmbeddedAuthRequest) => Promise<boolean>;
  walletConnectQrUrl: string | null;
  connectWalletConnect: () => Promise<boolean>;
  cancelWalletConnect: () => void;
  sendEmbeddedEmailCode: (email: string) => Promise<void>;
  getEmbeddedExportSession: () => Promise<EmbeddedExportSession | null>;
  publicClient: PublicClient;
  walletClient: WalletClient | null;
  telemetry: TelemetryData;
  history: EpochHistoryPoint[];
  minerStatus: MinerApiStatus | null;
  loadingData: boolean;
  loadingMiner: boolean;
  pendingReferrer: Address | null;
  connect: () => Promise<void>;
  disconnect: () => void;
  switchToTargetChain: () => Promise<boolean>;
  updateWalletRpc: () => Promise<boolean>;
  ensureTargetChain: () => Promise<boolean>;
  refresh: (opts?: { fresh?: boolean }) => Promise<void>;
  waitForTx: (hash: Hash) => Promise<TransactionReceipt>;
}

const ProtocolContext = createContext<ProtocolContextValue | null>(null);

export function ProtocolProvider({ children }: { children: ReactNode }) {
  const chain = useMemo(() => getConfiguredChain(), []);
  const publicClient = useMemo(() => createBatchedRpcClient(), []);
  const refreshGuardRef = useRef(createAsyncRaceGuard());
  const freshUntilRef = useRef(0);
  const lastHistoryEpochRef = useRef<number | null>(null);
  const lastRefreshAtRef = useRef(0);
  const restoredRef = useRef(false);
  const userInteractedRef = useRef(false);
  const ensureChainInFlightRef = useRef<Promise<boolean> | null>(null);
  const switchChainInFlightRef = useRef<Promise<boolean> | null>(null);
  const suppressDisconnectRef = useRef(false);
  const updateRpcInFlightRef = useRef<Promise<boolean> | null>(null);
  const wcAttemptRef = useRef(0);
  const addressRef = useRef<Address | null>(null);

  const [eip6963Wallets, setEip6963Wallets] = useState<DiscoveredWallet[]>([]);
  const [activeProvider, setActiveProvider] = useState<WalletProvider | null>(null);
  const [activeConnectorId, setActiveConnectorId] = useState<string | null>(null);
  const [hasStoredEmbeddedPasskey, setHasStoredEmbeddedPasskey] = useState(false);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [walletConnectQrUrl, setWalletConnectQrUrl] = useState<string | null>(null);
  const [address, setAddress] = useState<Address | null>(null);
  addressRef.current = address;
  const [ethBalanceWei, setEthBalanceWei] = useState<bigint | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [walletRpcHealth, setWalletRpcHealth] = useState<WalletRpcHealth>("ok");
  const [connecting, setConnecting] = useState(false);
  const [switchingChain, setSwitchingChain] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryData>(() =>
    buildPreLaunchFallbackTelemetry(),
  );
  const [history, setHistory] = useState<EpochHistoryPoint[]>([]);
  const [minerStatus, setMinerStatus] = useState<MinerApiStatus | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [loadingMiner, setLoadingMiner] = useState(false);
  const [rawPendingReferrer, setRawPendingReferrer] = useState<Address | null>(() => {
    if (typeof window === "undefined") return null;
    const fromUrl = captureReferrerFromSearch(window.location.search);
    if (fromUrl) {
      saveStoredReferrer(fromUrl);
      return fromUrl;
    }
    return loadStoredReferrer();
  });

  // Clear localStorage pending referrer once bound on-chain OR when testing one's own ?ref= link
  useEffect(() => {
    if (
      shouldClearStoredReferrer(
        rawPendingReferrer,
        address,
        minerStatus?.onChain?.referral?.referrer,
      )
    ) {
      saveStoredReferrer(null);
      setRawPendingReferrer(null);
    }
  }, [address, minerStatus, rawPendingReferrer]);

  const pendingReferrer = useMemo(
    () =>
      getActivePendingReferrer(
        rawPendingReferrer,
        address,
        minerStatus?.onChain?.referral?.referrer,
      ),
    [rawPendingReferrer, address, minerStatus],
  );

  // Discover installed EIP-6963 browser wallets (Rabby, MetaMask, Phantom, Rainbow, etc.)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onAnnounce = (event: Event) => {
      const wallet = normalizeEip6963Announcement(
        (event as CustomEvent<Eip6963Announcement>).detail,
      );
      if (!wallet) return;
      setEip6963Wallets((prev) => mergeDiscoveredWallet(prev, wallet));
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    return () => window.removeEventListener("eip6963:announceProvider", onAnnounce);
  }, []);

  // Preload lazy thirdweb chunk + check stored passkey ONLY when the connect modal opens (0 bytes on landing)
  useEffect(() => {
    if (!connectModalOpen || !APP_CONFIG.thirdwebClientId) return;
    let cancelled = false;
    void loadThirdwebModule()
      .then((mod) => mod.hasThirdwebPasskey(APP_CONFIG.thirdwebClientId))
      .then((stored) => {
        if (!cancelled) setHasStoredEmbeddedPasskey(stored);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [connectModalOpen]);

  const availableWallets = useMemo(
    () =>
      buildBrowserWalletList(
        eip6963Wallets,
        typeof window !== "undefined" ? window.ethereum : null,
      ),
    [eip6963Wallets],
  );

  const walletClient = useMemo(() => {
    if (!activeProvider || !address) return null;
    return createWalletClient({
      account: address,
      chain,
      transport: custom(activeProvider),
    });
  }, [activeProvider, address, chain]);

  const refresh = useCallback(
    async (opts?: { fresh?: boolean }) => {
      const seq = refreshGuardRef.current.next();
      const nowMs = Date.now();
      const { useFresh, nextFreshUntilMs } = resolveTelemetryFreshWindow(
        Boolean(opts?.fresh),
        nowMs,
        freshUntilRef.current,
      );
      freshUntilRef.current = nextFreshUntilMs;
      lastRefreshAtRef.current = nowMs;
      const deployed = isDeployedAddress(APP_CONFIG.pulseTokenAddress);
      const shouldFetchHistory =
        deployed && (Boolean(opts?.fresh) || lastHistoryEpochRef.current === null);
      if (address && deployed) setLoadingMiner(true);
      try {
        const [tel, hist, miner, ethBal] = await Promise.all([
          fetchTelemetry({ fresh: useFresh }),
          shouldFetchHistory ? fetchTelemetryHistory(90) : Promise.resolve(null),
          address && deployed
            ? fetchMinerStatus(address, { fresh: useFresh })
            : Promise.resolve(null),
          address ? publicClient.getBalance({ address }).catch(() => null) : Promise.resolve(null),
        ]);
        if (!refreshGuardRef.current.isCurrent(seq)) return;
        setTelemetry(tel);
        if (hist !== null) {
          setHistory(hist);
          lastHistoryEpochRef.current = tel.network.currentEpoch;
        } else if (
          deployed &&
          lastHistoryEpochRef.current !== null &&
          tel.network.currentEpoch !== lastHistoryEpochRef.current
        ) {
          // Only refetch 90-day epoch curves when the UTC day actually rolls over
          void fetchTelemetryHistory(90).then((nextHist) => {
            if (refreshGuardRef.current.isCurrent(seq)) {
              setHistory(nextHist);
              lastHistoryEpochRef.current = tel.network.currentEpoch;
            }
          });
        }
        setMinerStatus(miner);
        setEthBalanceWei((prev) => (!address ? null : ethBal !== null ? ethBal : prev));
      } finally {
        if (refreshGuardRef.current.isCurrent(seq)) {
          setLoadingData(false);
          setLoadingMiner(false);
        }
      }
    },
    [address, publicClient],
  );

  useEffect(() => {
    void refresh();
    const deployed = isDeployedAddress(APP_CONFIG.pulseTokenAddress);
    // Match 1-min Worker indexer cadence when live (5-min when pre-launch standby); skip hidden tabs
    const intervalMs = deployed ? 60_000 : 300_000;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refresh();
    }, intervalMs);
    const onVisible = () => {
      if (document.hidden) return;
      if (Date.now() - lastRefreshAtRef.current >= 30_000) {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // Silent reconnect strictly for an explicitly saved connector (never zombie-reconnects after DISCONNECT)
  useEffect(() => {
    if (restoredRef.current || userInteractedRef.current || activeProvider) return;

    const target = resolveSilentReconnectCandidate(loadSavedConnectorId(), availableWallets);
    if (!target) return;

    let cancelled = false;
    void (async () => {
      try {
        if (target.kind === "embedded") {
          if (!APP_CONFIG.thirdwebClientId) {
            restoredRef.current = true;
            saveConnectorId(null);
            return;
          }
          const mod = await loadThirdwebModule();
          const session = await mod.autoConnectThirdwebEmbedded({
            clientId: APP_CONFIG.thirdwebClientId,
            chainId: APP_CONFIG.chainId,
            rpcUrl: APP_CONFIG.rpcUrl,
          });
          if (cancelled || userInteractedRef.current) return;
          restoredRef.current = true;
          if (!session) {
            saveConnectorId(null);
            return;
          }
          setLoadingMiner(true);
          setEthBalanceWei(null);
          setActiveConnectorId(EMBEDDED_CONNECTOR_ID);
          setActiveProvider(session.provider);
          setAddress(getAddress(session.address));
          setChainId(session.chainId);
          return;
        }

        if (target.kind === "walletconnect") {
          const mod = await loadWalletConnectModule();
          const session = await mod.autoConnectWalletConnectSession({
            projectId: APP_CONFIG.walletConnectProjectId || undefined,
            chainId: APP_CONFIG.chainId,
            rpcUrl: APP_CONFIG.rpcUrl,
          });
          if (cancelled || userInteractedRef.current) return;
          restoredRef.current = true;
          if (!session) {
            saveConnectorId(null);
            return;
          }
          setLoadingMiner(true);
          setEthBalanceWei(null);
          setActiveConnectorId(WALLETCONNECT_CONNECTOR_ID);
          setActiveProvider(session.provider);
          setAddress(getAddress(session.address));
          setChainId(session.chainId);
          return;
        }

        const provider = target.provider;
        if (!provider || cancelled || userInteractedRef.current) return;

        const accounts = (await provider.request({ method: "eth_accounts" })) as string[];
        if (cancelled || userInteractedRef.current) return;
        if (!accounts[0]) {
          restoredRef.current = true;
          saveConnectorId(null);
          return;
        }
        const parsed = parseChainId(
          await provider.request({ method: "eth_chainId" }).catch(() => null),
        );
        if (cancelled || userInteractedRef.current) return;
        restoredRef.current = true;
        setLoadingMiner(true);
        setEthBalanceWei(null);
        setActiveConnectorId(target.id);
        setActiveProvider(provider);
        setAddress(getAddress(accounts[0]));
        setChainId(parsed);
      } catch {
        // Ignore silent probe failures
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeProvider, availableWallets]);

  // Subscribe to account, chain, & disconnect changes strictly on the currently active wallet provider
  useEffect(() => {
    if (!activeProvider) return;

    const clearSession = () => {
      refreshGuardRef.current.invalidate();
      saveConnectorId(null);
      setActiveConnectorId(null);
      setActiveProvider(null);
      setAddress(null);
      setChainId(null);
      setMinerStatus(null);
      setEthBalanceWei(null);
      setLoadingMiner(false);
    };

    const onAccountsChanged = (accounts: unknown) => {
      const list = Array.isArray(accounts) ? (accounts as string[]) : [];
      const nextAddr = list[0] ? getAddress(list[0]) : null;
      // Ignore transient empty-account ticks fired while switchToTargetChain revokes & re-requests stale permissions.
      if (!nextAddr && suppressDisconnectRef.current) return;
      if (!nextAddr) {
        setWalletError(null);
        clearSession();
        return;
      }
      // Same account re-emitted (e.g. WalletConnect chain switch or permission refresh): keep loaded state & never strand SYNCING...
      if (!shouldResetAccountOnChange(addressRef.current, nextAddr)) return;
      refreshGuardRef.current.invalidate();
      setWalletError(null);
      setMinerStatus(null);
      setEthBalanceWei(null);
      setLoadingMiner(true);
      setAddress(nextAddr);
    };
    const onChainChanged = (hexChain: unknown) => {
      const parsed = parseChainId(hexChain);
      if (parsed !== null) {
        setChainId(parsed);
        setWalletRpcHealth("ok");
        if (parsed === APP_CONFIG.chainId) setWalletError(null);
      }
    };
    const onDisconnect = () => {
      if (suppressDisconnectRef.current) return;
      clearSession();
    };

    activeProvider.on?.("accountsChanged", onAccountsChanged);
    activeProvider.on?.("chainChanged", onChainChanged);
    activeProvider.on?.("disconnect", onDisconnect);
    return () => {
      activeProvider.removeListener?.("accountsChanged", onAccountsChanged);
      activeProvider.removeListener?.("chainChanged", onChainChanged);
      activeProvider.removeListener?.("disconnect", onDisconnect);
    };
  }, [activeProvider]);

  const cancelWalletConnect = useCallback(() => {
    wcAttemptRef.current += 1;
    setWalletConnectQrUrl(null);
    setConnecting(false);
    setWalletError(null);
    if (walletConnectModulePromise) {
      void walletConnectModulePromise.then((mod) => mod.abortWalletConnectPairing());
    }
  }, []);

  const closeConnectModal = useCallback(() => {
    wcAttemptRef.current += 1;
    setWalletConnectQrUrl(null);
    setConnecting(false);
    setConnectModalOpen(false);
    if (walletConnectModulePromise) {
      void walletConnectModulePromise.then((mod) => mod.abortWalletConnectPairing());
    }
  }, []);

  const connectWalletConnect = useCallback(async (): Promise<boolean> => {
    userInteractedRef.current = true;
    setWalletError(null);

    const attemptId = ++wcAttemptRef.current;
    setWalletConnectQrUrl(null);
    setConnecting(true);

    try {
      const mod = await loadWalletConnectModule();
      if (attemptId !== wcAttemptRef.current) return false;

      const session = await mod.connectWalletConnectSession({
        projectId: APP_CONFIG.walletConnectProjectId || undefined,
        chainId: APP_CONFIG.chainId,
        rpcUrl: APP_CONFIG.rpcUrl,
        onDisplayUri: (uri) => {
          if (attemptId !== wcAttemptRef.current) return;
          void mod
            .renderWalletConnectQrDataUrl(uri)
            .then((dataUrl) => {
              if (attemptId === wcAttemptRef.current) setWalletConnectQrUrl(dataUrl);
            })
            .catch(() => undefined);
        },
      });

      if (attemptId !== wcAttemptRef.current) {
        void session.provider.disconnect?.().catch(() => undefined);
        return false;
      }

      const nextAddr = getAddress(session.address);
      const accountChanged = shouldResetAccountOnChange(addressRef.current, nextAddr);
      restoredRef.current = true;
      saveConnectorId(WALLETCONNECT_CONNECTOR_ID);
      setWalletConnectQrUrl(null);
      setConnectModalOpen(false);
      if (accountChanged) {
        refreshGuardRef.current.invalidate();
        setMinerStatus(null);
        setEthBalanceWei(null);
        setLoadingMiner(true);
      }
      setActiveConnectorId(WALLETCONNECT_CONNECTOR_ID);
      setActiveProvider(session.provider);
      setAddress(nextAddr);
      setChainId(session.chainId);
      return true;
    } catch (err) {
      if (attemptId !== wcAttemptRef.current) return false;
      setWalletConnectQrUrl(null);
      setWalletError(formatUserError(err, "WalletConnect connection cancelled."));
      return false;
    } finally {
      if (attemptId === wcAttemptRef.current) {
        setConnecting(false);
      }
    }
  }, []);

  const sendEmbeddedEmailCode = useCallback(async (email: string) => {
    if (!APP_CONFIG.thirdwebClientId) {
      throw new Error("Embedded wallet needs VITE_THIRDWEB_CLIENT_ID configured.");
    }
    const mod = await loadThirdwebModule();
    await mod.sendThirdwebEmailCode(APP_CONFIG.thirdwebClientId, email);
  }, []);

  const connectEmbedded = useCallback(async (auth: EmbeddedAuthRequest): Promise<boolean> => {
    userInteractedRef.current = true;
    setWalletError(null);

    if (!APP_CONFIG.thirdwebClientId) {
      setWalletError("Embedded wallet needs VITE_THIRDWEB_CLIENT_ID configured.");
      return false;
    }

    // Open OAuth popup synchronously inside user tap gesture so Safari/iOS never blocks it during chunk load
    let openedWindow: Window | null = null;
    if (
      (auth.strategy === "google" || auth.strategy === "apple") &&
      typeof window !== "undefined"
    ) {
      openedWindow = window.open(
        buildThirdwebOAuthPopupUrl(auth.strategy, APP_CONFIG.thirdwebClientId),
        `Login to ${auth.strategy}`,
        "width=380,height=560",
      );
    }

    setConnecting(true);
    try {
      const mod = await loadThirdwebModule();
      const session = await mod.connectThirdwebEmbedded({
        clientId: APP_CONFIG.thirdwebClientId,
        chainId: APP_CONFIG.chainId,
        rpcUrl: APP_CONFIG.rpcUrl,
        auth,
        openedWindow,
      });
      const nextAddr = getAddress(session.address);
      const accountChanged = shouldResetAccountOnChange(addressRef.current, nextAddr);
      restoredRef.current = true;
      saveConnectorId(EMBEDDED_CONNECTOR_ID);
      setConnectModalOpen(false);
      if (accountChanged) {
        refreshGuardRef.current.invalidate();
        setMinerStatus(null);
        setEthBalanceWei(null);
        setLoadingMiner(true);
      }
      setActiveConnectorId(EMBEDDED_CONNECTOR_ID);
      setActiveProvider(session.provider);
      setAddress(nextAddr);
      setChainId(session.chainId);
      if (auth.strategy === "passkey") setHasStoredEmbeddedPasskey(true);
      return true;
    } catch (err) {
      if (openedWindow && !openedWindow.closed) {
        try {
          openedWindow.close();
        } catch {
          // Ignore cross-origin close restrictions
        }
      }
      setWalletError(formatUserError(err, "Sign-in cancelled."));
      return false;
    } finally {
      setConnecting(false);
    }
  }, []);

  const connectWith = useCallback(
    async (connectorId: string) => {
      userInteractedRef.current = true;
      setConnectModalOpen(false);
      setWalletError(null);

      const provider = availableWallets.find((w) => w.id === connectorId)?.provider ?? null;
      if (!provider) {
        setWalletError("Selected wallet is unavailable in this browser.");
        return;
      }

      setConnecting(true);
      try {
        const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
        if (!accounts[0]) return;
        const parsed = parseChainId(
          await provider.request({ method: "eth_chainId" }).catch(() => null),
        );
        const nextAddr = getAddress(accounts[0]);
        const accountChanged = shouldResetAccountOnChange(addressRef.current, nextAddr);
        restoredRef.current = true;
        saveConnectorId(connectorId);
        if (accountChanged) {
          refreshGuardRef.current.invalidate();
          setMinerStatus(null);
          setEthBalanceWei(null);
          setLoadingMiner(true);
        }
        setActiveConnectorId(connectorId);
        setActiveProvider(provider);
        setAddress(nextAddr);
        setChainId(parsed);
      } catch (err) {
        setWalletError(formatUserError(err, "Wallet connection cancelled."));
      } finally {
        setConnecting(false);
      }
    },
    [availableWallets],
  );

  const connect = useCallback(async () => {
    setWalletError(null);
    resolveConnectAction(availableWallets);
    setConnectModalOpen(true);
  }, [availableWallets]);

  const disconnect = useCallback(() => {
    userInteractedRef.current = true;
    restoredRef.current = true;
    ensureChainInFlightRef.current = null;
    switchChainInFlightRef.current = null;
    suppressDisconnectRef.current = false;
    updateRpcInFlightRef.current = null;
    refreshGuardRef.current.invalidate();
    if (
      activeConnectorId !== EMBEDDED_CONNECTOR_ID &&
      activeConnectorId !== WALLETCONNECT_CONNECTOR_ID
    ) {
      void activeProvider
        ?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] })
        .catch(() => undefined);
    }
    void activeProvider?.disconnect?.().catch(() => undefined);
    wcAttemptRef.current += 1;
    saveConnectorId(null);
    setWalletConnectQrUrl(null);
    setConnectModalOpen(false);
    setWalletError(null);
    setActiveConnectorId(null);
    setActiveProvider(null);
    setAddress(null);
    setChainId(null);
    setWalletRpcHealth("ok");
    setEthBalanceWei(null);
    setMinerStatus(null);
    setLoadingMiner(false);
  }, [activeConnectorId, activeProvider]);

  const getEmbeddedExportSession = useCallback(async (): Promise<EmbeddedExportSession | null> => {
    if (activeConnectorId !== EMBEDDED_CONNECTOR_ID || !APP_CONFIG.thirdwebClientId) return null;
    const mod = await loadThirdwebModule();
    return mod.getThirdwebExportSession(APP_CONFIG.thirdwebClientId);
  }, [activeConnectorId]);

  const switchToTargetChain = useCallback(async (): Promise<boolean> => {
    if (!activeProvider) return false;
    if (switchChainInFlightRef.current) return switchChainInFlightRef.current;
    const task = (async () => {
      setWalletError(null);
      setSwitchingChain(true);
      suppressDisconnectRef.current = true;
      try {
        const res = await switchProviderToChain(
          activeProvider,
          chain,
          APP_CONFIG.rpcUrl,
          APP_CONFIG.explorerBase,
        );
        if (res.account) {
          setAddress(getAddress(res.account));
        }
        if (res.chainId !== null) setChainId(res.chainId);
        if (!res.ok) {
          // If permission-reset revoked eth_accounts and the user cancelled re-auth, sync disconnected UI cleanly.
          try {
            const remaining = (await activeProvider.request({
              method: "eth_accounts",
            })) as string[];
            if (Array.isArray(remaining) && remaining.length === 0) {
              saveConnectorId(null);
              setActiveConnectorId(null);
              setActiveProvider(null);
              setAddress(null);
              setChainId(null);
              setMinerStatus(null);
              setEthBalanceWei(null);
            }
          } catch {
            // Keep current state if wallet doesn't answer eth_accounts probe
          }
          setWalletError(formatUserError(res.error, "Failed to switch network."));
          return false;
        }
        return true;
      } finally {
        suppressDisconnectRef.current = false;
        setSwitchingChain(false);
      }
    })();
    switchChainInFlightRef.current = task;
    try {
      return await task;
    } finally {
      if (switchChainInFlightRef.current === task) {
        switchChainInFlightRef.current = null;
      }
    }
  }, [activeProvider, chain]);

  // Probe connected wallet's own RPC when on the target chain so stale/offline custom RPCs surface immediately
  useEffect(() => {
    if (
      !activeProvider ||
      !address ||
      activeConnectorId === EMBEDDED_CONNECTOR_ID ||
      activeConnectorId === WALLETCONNECT_CONNECTOR_ID ||
      chainId !== APP_CONFIG.chainId ||
      !isDeployedAddress(APP_CONFIG.pulseTokenAddress)
    ) {
      setWalletRpcHealth("ok");
      return;
    }
    let cancelled = false;
    void checkWalletRpcHealth(activeProvider, APP_CONFIG.pulseTokenAddress).then((health) => {
      if (!cancelled) setWalletRpcHealth(health);
    });
    return () => {
      cancelled = true;
    };
  }, [activeConnectorId, activeProvider, address, chainId]);

  const updateWalletRpc = useCallback(async (): Promise<boolean> => {
    if (!activeProvider) return false;
    if (updateRpcInFlightRef.current) return updateRpcInFlightRef.current;
    const task = (async () => {
      const targetHex = `0x${chain.id.toString(16)}`;
      try {
        await activeProvider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: targetHex,
              chainName: chain.name,
              nativeCurrency: chain.nativeCurrency,
              rpcUrls: [APP_CONFIG.rpcUrl],
              blockExplorerUrls: [APP_CONFIG.explorerBase],
            },
          ],
        });
      } catch {
        // Some mobile wallets ignore wallet_addEthereumChain for an already-saved chainId; re-probe below
      }
      const health = await checkWalletRpcHealth(activeProvider, APP_CONFIG.pulseTokenAddress);
      setWalletRpcHealth(health);
      if (health === "ok") {
        setWalletError(null);
        pushToast("success", "Wallet RPC synced.");
        return true;
      }
      pushToast("error", "Wallet RPC timed out — tap [UPDATE RPC] or [COPY RPC] in the top bar.");
      return false;
    })();
    updateRpcInFlightRef.current = task;
    try {
      return await task;
    } finally {
      if (updateRpcInFlightRef.current === task) {
        updateRpcInFlightRef.current = null;
      }
    }
  }, [activeProvider, chain]);

  const ensureTargetChain = useCallback(async (): Promise<boolean> => {
    if (!activeProvider) return false;
    if (activeConnectorId === EMBEDDED_CONNECTOR_ID) return true;
    if (ensureChainInFlightRef.current) return ensureChainInFlightRef.current;
    const task = (async () => {
      let activeChainId = chainId;
      if (activeChainId === null) {
        try {
          activeChainId = parseChainId(await activeProvider.request({ method: "eth_chainId" }));
          if (activeChainId !== null) setChainId(activeChainId);
        } catch {
          // Proceed to switch prompt below if probe failed
        }
      }
      if (activeChainId !== APP_CONFIG.chainId) {
        const switched = await switchToTargetChain();
        if (!switched) return false;
      }
      if (isDeployedAddress(APP_CONFIG.pulseTokenAddress)) {
        const health = await checkWalletRpcHealth(activeProvider, APP_CONFIG.pulseTokenAddress);
        setWalletRpcHealth(health);
        if (health !== "ok") {
          return updateWalletRpc();
        }
      }
      return true;
    })();
    ensureChainInFlightRef.current = task;
    try {
      return await task;
    } finally {
      if (ensureChainInFlightRef.current === task) {
        ensureChainInFlightRef.current = null;
      }
    }
  }, [activeConnectorId, activeProvider, chainId, switchToTargetChain, updateWalletRpc]);

  const waitForTx = useCallback(
    (hash: Hash) => awaitConfirmedReceipt(publicClient, hash, () => refresh({ fresh: true })),
    [publicClient, refresh],
  );

  const clearWalletError = useCallback(() => {
    setWalletError(null);
  }, []);

  const isWrongChain = chainId !== null && chainId !== APP_CONFIG.chainId;
  const isEmbeddedWallet = activeConnectorId === EMBEDDED_CONNECTOR_ID;

  const value: ProtocolContextValue = {
    address,
    ethBalanceWei,
    chainId,
    isWrongChain,
    isEmbeddedWallet,
    hasStoredEmbeddedPasskey,
    walletRpcHealth,
    connecting,
    switchingChain,
    walletError,
    clearWalletError,
    availableWallets,
    connectModalOpen,
    closeConnectModal,
    connectWith,
    connectEmbedded,
    walletConnectQrUrl,
    connectWalletConnect,
    cancelWalletConnect,
    sendEmbeddedEmailCode,
    getEmbeddedExportSession,
    publicClient,
    walletClient,
    telemetry,
    history,
    minerStatus,
    loadingData,
    loadingMiner,
    pendingReferrer,
    connect,
    disconnect,
    switchToTargetChain,
    updateWalletRpc,
    ensureTargetChain,
    refresh,
    waitForTx,
  };

  return <ProtocolContext.Provider value={value}>{children}</ProtocolContext.Provider>;
}

export function useProtocol() {
  const ctx = useContext(ProtocolContext);
  if (!ctx) throw new Error("useProtocol must be used inside ProtocolProvider");
  return ctx;
}
