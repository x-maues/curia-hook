import { useEffect } from "react";
import { Link, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import Landing from "./pages/Landing";
import AppPage from "./pages/AppPage";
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
          <NavLink to="/app">App</NavLink>
          <NavLink to="/policies">Policies</NavLink>
          <a href={DOCS.readme} target="_blank" rel="noreferrer">
            Docs
          </a>
          <a href={DOCS.research} target="_blank" rel="noreferrer">
            Research
          </a>
        </nav>
        <ConnectButton chainStatus="icon" showBalance={false} accountStatus="address" label="Connect wallet" />
      </header>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/app" element={<AppPage />} />
        <Route path="/policies" element={<Policies />} />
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
          <Link to="/policies">Policies</Link>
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
