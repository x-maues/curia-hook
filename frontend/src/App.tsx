import { useEffect } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import Landing from "./pages/Landing";
import AppPage, { LegacyAppRedirect } from "./pages/AppPage";
import Research from "./pages/Research";
import Create from "./pages/Create";
import Pools from "./pages/Pools";
import Policies from "./pages/Policies";
import { ADDR, DOCS, GITHUB } from "./lib/config";
import { addrUrl } from "./lib/format";

function Logo() {
  return (
    <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden="true">
      <path d="M6 25 V13 M16 25 V7 M26 25 V16" stroke="#8b6cff" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M3 27 H29" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export default function App() {
  const { pathname } = useLocation();
  const inPools = pathname.startsWith("/pools");
  return (
    <>
      <ScrollToTop />
      <header className="nav">
        <Link to="/" className="brand">
          <Logo />
          curia
        </Link>
        <nav className="nav-links">
          <NavLink to="/" end>
            Overview
          </NavLink>
          <NavLink to="/pools" className={() => (inPools ? "active" : "")}>
            Pools
          </NavLink>
          <NavLink to="/fee-rules">Fee rules</NavLink>
          <NavLink to="/research">Research</NavLink>
          <a href={DOCS.readme} target="_blank" rel="noreferrer">
            Docs
          </a>
        </nav>
        <ConnectButton chainStatus="icon" showBalance={false} accountStatus="address" label="Connect wallet" />
      </header>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/app" element={<LegacyAppRedirect />} />
        <Route path="/fee-rules" element={<Policies />} />
        <Route path="/policies" element={<Navigate to="/fee-rules" replace />} />
        <Route path="/research" element={<Research />} />
        <Route path="/pools" element={<Pools />} />
        <Route path="/pools/:slug" element={<AppPage />} />
        <Route path="/pools/:slug/:view" element={<AppPage />} />
        <Route path="/pools/new" element={<Create />} />
        <Route path="/create" element={<Navigate to="/pools/new" replace />} />
        <Route
          path="*"
          element={
            <main className="page notfound">
              <h1>Nothing here.</h1>
              <Link to="/" className="btn primary">
                Back to overview
              </Link>
            </main>
          }
        />
      </Routes>
      <footer className="footer">
        <div className="brand" style={{ fontSize: 16 }}>
          <Logo />
          curia
        </div>
        <span className="hint">Curated fee policy for Uniswap v4. Testnet deployment on Unichain Sepolia; unaudited.</span>
        <nav>
          <a href={DOCS.readme} target="_blank" rel="noreferrer">
            Docs
          </a>
          <a href={DOCS.research} target="_blank" rel="noreferrer">
            Research
          </a>
          <Link to="/fee-rules">Fee rules</Link>
          <a href={addrUrl(ADDR.hook)} target="_blank" rel="noreferrer">
            Contract
          </a>
          <a href={GITHUB} target="_blank" rel="noreferrer">
            GitHub
          </a>
        </nav>
      </footer>
    </>
  );
}
