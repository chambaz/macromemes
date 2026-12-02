"""Backtest each worldview token at 2x after estimated funding, for the web app's charts.

Model: rebalanced daily to target leverage; longs pay 5.5% a year of notional on GOLD, OIL and TLT
(Phoenix's funding formula with zero premium), FX pays 0; TLT is price only, as the perp tracks
price. Before trading fees. Prices are Yahoo Finance daily closes (GC=F, CL=F, TLT, EURUSD=X).

Usage: python3 -I scripts/backtest.py <yahoo data dir> > web/src/data/backtests.json
"""
import json, sys
from datetime import UTC, datetime
from pathlib import Path

D = Path(sys.argv[1])
LEVERAGE = 2
FUNDING = {"GOLD": 0.055, "WTIOIL": 0.055, "TLT": 0.055, "EURUSD": 0.0}  # a year, paid by longs
FILES = {"GOLD": ("GC", True), "WTIOIL": ("CL", True), "TLT": ("TLT", False), "EURUSD": ("EURUSD", True)}
BASKETS = {
    "BRRR": {"GOLD": 0.8, "EURUSD": 0.2},
    "HAWK": {"GOLD": -0.8, "EURUSD": -0.2},
    "HFL": {"TLT": -0.6, "EURUSD": -0.4},
    "PIVOT": {"TLT": 0.6, "EURUSD": 0.4},
    "STICKY": {"WTIOIL": 0.25, "TLT": -0.75},
    "TRANSITORY": {"WTIOIL": -0.25, "TLT": 0.75},
}


def yahoo(name, adjusted):
    r = json.load(open(D / f"yahoo_{name}.json"))["chart"]["result"][0]
    adj = (r["indicators"].get("adjclose") or [{}])[0].get("adjclose") if adjusted else None
    closes = adj or r["indicators"]["quote"][0]["close"]
    return {datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%d"): p for t, p in zip(r["timestamp"], closes) if p and p > 0}


prices = {leg: yahoo(*spec) for leg, spec in FILES.items()}
days = [d for d in sorted(set.intersection(*map(set, prices.values()))) if d >= "2015-01-01"]
weekly = set(days[::5]) | {days[-1]}

series = {}
for symbol, weights in BASKETS.items():
    value, points = 1.0, [[days[0], 1.0]]
    for a, b in zip(days, days[1:]):
        years = (datetime.fromisoformat(b) - datetime.fromisoformat(a)).days / 365
        move = sum(w * (prices[leg][b] / prices[leg][a] - 1) for leg, w in weights.items())
        funding = sum(w * FUNDING[leg] for leg, w in weights.items()) * years
        value *= max(0.0, 1 + LEVERAGE * (move - funding))
        if b in weekly:
            points.append([b, round(value, 4)])
    series[symbol] = points

json.dump({"from": days[0], "to": days[-1], "leverage": LEVERAGE, "series": series}, sys.stdout, separators=(",", ":"))
