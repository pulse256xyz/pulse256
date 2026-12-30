import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router";
import { Layout } from "./components/Layout";
import "./globals.css";
import { initAppUpdateMonitor, initPwaInstallListener } from "./lib/pwa";
import { ProtocolProvider } from "./lib/wallet";
import { GenesisPage } from "./pages/GenesisPage";
import { PulseAppPage } from "./pages/PulseAppPage";
import { TelemetryPage } from "./pages/TelemetryPage";

initPwaInstallListener();

if (import.meta.env.PROD) {
  initAppUpdateMonitor();
}

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Missing #root mount element");

function CheckRouteRedirect() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const target = params.get("check") || params.get("addr");
  const next = target ? `/?check=${encodeURIComponent(target)}#check` : "/#check";
  return <Navigate to={next} replace />;
}

createRoot(rootEl).render(
  <StrictMode>
    <BrowserRouter>
      <ProtocolProvider>
        <Layout>
          <Routes>
            <Route path="/" element={<GenesisPage />} />
            <Route path="/pulse" element={<PulseAppPage />} />
            <Route path="/mode" element={<Navigate to="/pulse?view=mode" replace />} />
            <Route path="/economy" element={<TelemetryPage />} />
            <Route path="/telemetry" element={<Navigate to="/economy" replace />} />
            <Route path="/security" element={<Navigate to="/#security" replace />} />
            <Route path="/check" element={<CheckRouteRedirect />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Layout>
      </ProtocolProvider>
    </BrowserRouter>
  </StrictMode>,
);
