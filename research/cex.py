"""The outside market: Binance spot ETH/USDC, one-minute candles, for the study window. Public archive
(data.binance.vision), no key. USDC rather than USDT so a stablecoin basis does not masquerade as a price gap.

    python3 cex.py             # downloads to data/binance/, writes data/binance_ethusdc_1m.json

price_at(t) interpolates between a minute's open (at its start) and close (at its end). Residual error is the
intra-minute path, a few basis points in quiet markets and more in fast ones.
"""
import bisect, csv, io, json, os, urllib.request, zipfile

DATA = os.path.join(os.path.dirname(__file__), "data")
RAW = os.path.join(DATA, "binance")
BASE = "https://data.binance.vision/data/spot"
MONTHS = [f"2025-12"] + [f"2026-{m:02d}" for m in range(1, 11)]
DAYS = [f"2026-11-{d:02d}" for d in range(1, 31)] + ["2026-12-01"]
OUT = os.path.join(DATA, "binance_ethusdc_1m.json")


def get(url, path):
    if not os.path.exists(path):
        req = urllib.request.Request(url, headers={"User-Agent": "research"})
        open(path, "wb").write(urllib.request.urlopen(req, timeout=120).read())
    return path


def rows(path):
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            for r in csv.reader(io.TextIOWrapper(z.open(name))):
                if not r or not r[0].isdigit():
                    continue
                t = int(r[0])
                t = t // 1_000_000 if t > 10**14 else t // 1000  # spot archives switched to microseconds in 2025
                yield t, float(r[1]), float(r[4])


def load():
    d = json.load(open(OUT))
    ts, op, cl = d["t"], d["open"], d["close"]

    def price_at(t):
        i = bisect.bisect_right(ts, t) - 1
        if i < 0 or t - ts[i] > 120:
            return None  # no candle: a gap in the archive
        frac = min(1.0, (t - ts[i]) / 60)
        return op[i] + (cl[i] - op[i]) * frac

    return price_at


if __name__ == "__main__":
    os.makedirs(RAW, exist_ok=True)
    files = [get(f"{BASE}/monthly/klines/ETHUSDC/1m/ETHUSDC-1m-{m}.zip", os.path.join(RAW, f"ETHUSDC-1m-{m}.zip")) for m in MONTHS]
    files += [get(f"{BASE}/daily/klines/ETHUSDC/1m/ETHUSDC-1m-{d}.zip", os.path.join(RAW, f"ETHUSDC-1m-{d}.zip")) for d in DAYS]
    seen = {}
    for f in files:
        for t, o, c in rows(f):
            seen[t] = (o, c)
    ts = sorted(seen)
    json.dump({"t": ts, "open": [seen[t][0] for t in ts], "close": [seen[t][1] for t in ts]}, open(OUT, "w"))
    gaps = sum(1 for a, b in zip(ts, ts[1:]) if b - a > 60)
    print(f"{len(ts):,} minutes, {ts[0]} to {ts[-1]}, {gaps} gaps")
