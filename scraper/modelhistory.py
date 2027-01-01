"""Permanent daily per-model price summaries.

Daily snapshots in data/history/ store listing IDs and prices only. data/state.json maps a
listing to a model key, but scraper/run.py drops state entries unseen for HISTORY_DAYS
(120 days). After that prune, an old snapshot row can no longer be assigned to a model.

This module writes two generated files that are never pruned:
  data/model-history.json       one compact row per model per day
  data/listing-model-map.json   listing id -> model key, kept after state is pruned

A seed backfill lives on main under data-seed/ because the mapping expires and because
another change may alter paused-dealer handling. The daily job merges that seed
idempotently: a date already present in model-history.json is left unchanged. After the
merge it also summarizes any snapshot days after the last stored date, so a gap between
the seed and the first post-merge run is not lost.

Usage:
    python -m scraper.modelhistory backfill --data DIR --out-dir data-seed
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import statistics
import sys
from pathlib import Path

from .dealers import PAUSED_DEALERS

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("USEDGLASS_DATA", ROOT / "data"))
SEED_DIR = ROOT / "data-seed"
HISTORY_NAME = "model-history.json"
MAP_NAME = "listing-model-map.json"
SEED_HISTORY_NAME = "model-history-backfill.json"
SEED_MAP_NAME = "listing-model-map.json"

ROW_FIELDS = ("median", "min", "max", "p25", "p75", "listing_count", "dealer_count")
HISTORY_ABOUT = (
    "GENERATED daily per-model used-price summaries. Never pruned. "
    "Each row is [median, min, max, p25, p75, listing_count, dealer_count] of asking prices "
    "observed that day. Written by scraper/modelhistory.py."
)
MAP_ABOUT = (
    "GENERATED listing id to model key map for listings that appeared in daily snapshots. "
    "Kept after state.json entries are pruned. Written by scraper/modelhistory.py."
)
SEED_HISTORY_ABOUT = (
    "GENERATED seed, do not edit by hand. Backfill of daily per-model price summaries from "
    "every snapshot then on the data branch, using state.json for the listing-to-model map. "
    "Paused dealers from PAUSED_DEALERS are excluded. "
    "Each row is [median, min, max, p25, p75, listing_count, dealer_count]. "
    "The daily job merges this file into data/model-history.json and never overwrites a date "
    "already stored there."
)
SEED_MAP_ABOUT = (
    "GENERATED seed, do not edit by hand. Listing id to model key for snapshot listings "
    "that had a model key in state.json when the backfill ran, excluding paused dealers. "
    "The daily job merges this file into data/listing-model-map.json and never deletes an id."
)


class HistoryFileError(RuntimeError):
    """A permanent history file exists but cannot be read or parsed."""


def load(path: Path, default):
    """Lenient loader for snapshots and state during backfill helpers.

    Permanent history files must use load_permanent() so a corrupt file is never
    treated as empty and overwritten.
    """
    try:
        return json.loads(path.read_text())
    except Exception:
        return default


def load_permanent(path: Path, default):
    """Read a JSON object. Missing file returns default. Existing unreadable file fails."""
    if not path.exists():
        return default
    try:
        obj = json.loads(path.read_text())
    except Exception as exc:
        raise HistoryFileError(
            f"{path} exists but cannot be read or parsed ({type(exc).__name__}: {exc}). "
            "Refusing to overwrite permanent history."
        ) from exc
    if not isinstance(obj, dict):
        raise HistoryFileError(
            f"{path} exists but is not a JSON object. Refusing to overwrite permanent history."
        )
    return obj


def save(path: Path, obj, compact: bool = False):
    path.parent.mkdir(parents=True, exist_ok=True)
    txt = json.dumps(obj, ensure_ascii=False, separators=(",", ":")) if compact else json.dumps(obj, ensure_ascii=False, indent=1)
    path.write_text(txt + "\n")


def model_key_ok(key) -> bool:
    """Same slug rule as scraper.run.model_key_ok, kept local to avoid a circular import."""
    if not isinstance(key, str) or not 1 <= len(key) <= 120 or key != key.lower() or not key[0].isalnum():
        return False
    return all(c.isalnum() or c in "-_" for c in key)


def dealer_from_listing_id(listing_id: str) -> str:
    """Listing ids are '{dealer_id}-{hash}'. Dealer ids currently contain no hyphen."""
    if not isinstance(listing_id, str) or "-" not in listing_id:
        return listing_id if isinstance(listing_id, str) else ""
    return listing_id.rsplit("-", 1)[0]


def _price(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not value > 0:
        return None
    return round(float(value), 2)


def percentile(sorted_prices: list[float], p: float) -> float:
    """Inclusive linear percentile on an already sorted non-empty list. p is 0..1."""
    if len(sorted_prices) == 1:
        return sorted_prices[0]
    k = (len(sorted_prices) - 1) * p
    lo = int(k)
    hi = min(lo + 1, len(sorted_prices) - 1)
    if lo == hi:
        return sorted_prices[lo]
    frac = k - lo
    return sorted_prices[lo] + (sorted_prices[hi] - sorted_prices[lo]) * frac


def summarize_prices(prices: list[float], dealers: set[str]) -> dict | None:
    """One model-day row. None when there is no usable price."""
    clean = sorted(p for p in (_price(v) for v in prices) if p is not None)
    if not clean:
        return None
    dealer_ids = {d for d in dealers if isinstance(d, str) and d}
    return {
        "median": round(float(statistics.median(clean)), 2),
        "min": clean[0],
        "max": clean[-1],
        "p25": round(float(percentile(clean, 0.25)), 2),
        "p75": round(float(percentile(clean, 0.75)), 2),
        "listing_count": len(clean),
        "dealer_count": len(dealer_ids),
    }


def summarize_observations(rows: list[tuple[str, float, str]], exclude_dealers: set[str] | None = None) -> dict:
    """rows: (model_id, price, dealer_id). Returns {model_id: stats}."""
    skip = exclude_dealers or set()
    grouped: dict[str, list[float]] = {}
    dealers: dict[str, set[str]] = {}
    for model_id, price, dealer_id in rows:
        if not model_key_ok(model_id):
            continue
        if dealer_id in skip:
            continue
        parsed = _price(price)
        if parsed is None:
            continue
        grouped.setdefault(model_id, []).append(parsed)
        dealers.setdefault(model_id, set()).add(dealer_id)
    out = {}
    for model_id in sorted(grouped):
        stats = summarize_prices(grouped[model_id], dealers[model_id])
        if stats:
            out[model_id] = stats
    return out


def unpack_row(row):
    """Accept a dict row or the compact on-disk array."""
    if isinstance(row, dict):
        return row
    if isinstance(row, list) and len(row) == len(ROW_FIELDS):
        return dict(zip(ROW_FIELDS, row))
    return None


def pack_row(row) -> list:
    stats = unpack_row(row) or {}
    return [stats.get(k) for k in ROW_FIELDS]


def unpack_history(blob) -> dict:
    out = empty_history()
    if not isinstance(blob, dict):
        return out
    days = {}
    for date, models in _days(blob).items():
        if not _iso(date) or not isinstance(models, dict):
            continue
        packed = {}
        for model_id, row in models.items():
            stats = unpack_row(row)
            if model_key_ok(model_id) and stats:
                packed[model_id] = stats
        days[date] = packed
    out["days"] = days
    if _iso(blob.get("updated")):
        out["updated"] = blob["updated"]
    for key, value in blob.items():
        if key not in out:
            out[key] = value
    return out


def pack_history(blob: dict) -> dict:
    src = unpack_history(blob)
    out = {k: v for k, v in src.items() if k != "days"}
    out["row_fields"] = list(ROW_FIELDS)
    out["days"] = {
        date: {model_id: pack_row(row) for model_id, row in models.items()}
        for date, models in src["days"].items()
    }
    return out


def empty_history() -> dict:
    return {"_about": HISTORY_ABOUT, "updated": None, "row_fields": list(ROW_FIELDS), "days": {}}


def empty_map() -> dict:
    return {"_about": MAP_ABOUT, "updated": None, "listings": {}}


def _days(blob) -> dict:
    if not isinstance(blob, dict):
        return {}
    days = blob.get("days")
    return days if isinstance(days, dict) else {}


def _listings(blob) -> dict:
    if not isinstance(blob, dict):
        return {}
    listings = blob.get("listings")
    return listings if isinstance(listings, dict) else {}


def merge_history(base: dict | None, incoming: dict | None, overwrite_dates: set[str] | None = None) -> dict:
    """Copy incoming dates that are missing from base.

    Dates already in base stay as they are, unless the date is in overwrite_dates.
    Running the same merge twice yields the same days.
    """
    overwrite_dates = overwrite_dates or set()
    out = empty_history()
    base_days = unpack_history(base)["days"]
    incoming_days = unpack_history(incoming)["days"]
    merged = {}
    for date, models in base_days.items():
        if _iso(date) and isinstance(models, dict):
            merged[date] = models
    for date, models in incoming_days.items():
        if not _iso(date) or not isinstance(models, dict):
            continue
        if date in merged and date not in overwrite_dates:
            continue
        merged[date] = models
    out["days"] = {d: merged[d] for d in sorted(merged)}
    updated = None
    for blob in (base, incoming):
        if isinstance(blob, dict) and _iso(blob.get("updated")):
            if updated is None or blob["updated"] > updated:
                updated = blob["updated"]
    if merged:
        last = max(merged)
        if updated is None or last > updated:
            updated = last
    out["updated"] = updated
    return out


def merge_listing_map(base: dict | None, incoming: dict | None, overwrite: bool = False) -> dict:
    """Union of listing maps. Existing ids stay unless overwrite is True. Never deletes."""
    out = empty_map()
    merged = {}
    for src in (_listings(base),):
        for lid, mk in src.items():
            if isinstance(lid, str) and lid and model_key_ok(mk):
                merged[lid] = mk
    for lid, mk in _listings(incoming).items():
        if not isinstance(lid, str) or not lid or not model_key_ok(mk):
            continue
        if lid in merged and not overwrite:
            continue
        merged[lid] = mk
    out["listings"] = {k: merged[k] for k in sorted(merged)}
    updated = None
    for blob in (base, incoming):
        if isinstance(blob, dict) and _iso(blob.get("updated")):
            if updated is None or blob["updated"] > updated:
                updated = blob["updated"]
    out["updated"] = updated
    return out


def _iso(value) -> str | None:
    if not isinstance(value, str) or len(value) != 10:
        return None
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        return None
    return value


def listing_map_from_state(state: dict, listing_ids: set[str] | None = None,
                          exclude_dealers: set[str] | None = None) -> dict:
    """listing id -> model key from state.json. Optional id filter and paused-dealer skip."""
    skip = exclude_dealers or set()
    out = {}
    for lid, row in (state or {}).items():
        if listing_ids is not None and lid not in listing_ids:
            continue
        if not isinstance(lid, str) or not isinstance(row, dict):
            continue
        if dealer_from_listing_id(lid) in skip:
            continue
        mk = row.get("mk")
        if model_key_ok(mk):
            out[lid] = mk
    return out


def snapshot_listing_ids(history_dir: Path) -> tuple[list[str], set[str]]:
    dates = []
    ids: set[str] = set()
    if not history_dir.is_dir():
        return dates, ids
    for path in sorted(history_dir.glob("????-??-??.json")):
        date = _iso(path.stem)
        if not date:
            continue
        blob = load_permanent(path, {})
        prices = blob.get("prices") if isinstance(blob, dict) else None
        if not isinstance(prices, dict):
            continue
        dates.append(date)
        ids.update(k for k in prices if isinstance(k, str))
    return dates, ids


def missing_days(dates: list[str]) -> list[str]:
    if not dates:
        return []
    start = dt.date.fromisoformat(dates[0])
    end = dt.date.fromisoformat(dates[-1])
    have = set(dates)
    missing = []
    day = start
    while day <= end:
        iso = day.isoformat()
        if iso not in have:
            missing.append(iso)
        day += dt.timedelta(days=1)
    return missing


def observations_from_snapshot(prices: dict, listing_map: dict) -> list[tuple[str, float, str]]:
    rows = []
    if not isinstance(prices, dict):
        return rows
    for lid, price in prices.items():
        if not isinstance(lid, str):
            continue
        mk = listing_map.get(lid)
        if not model_key_ok(mk):
            continue
        parsed = _price(price)
        if parsed is None:
            continue
        rows.append((mk, parsed, dealer_from_listing_id(lid)))
    return rows


def observations_from_listings(listings: list[dict], exclude_dealers: set[str] | None = None) -> list[tuple[str, float, str]]:
    skip = exclude_dealers or set()
    rows = []
    for x in listings or []:
        if not isinstance(x, dict):
            continue
        dealer_id = x.get("dealer_id")
        if dealer_id in skip:
            continue
        mk = x.get("model_key")
        price = _price(x.get("price_cad"))
        if not model_key_ok(mk) or price is None:
            continue
        if not isinstance(dealer_id, str) or not dealer_id:
            dealer_id = dealer_from_listing_id(x.get("id") or "")
        rows.append((mk, price, dealer_id))
    return rows


def backfill(data_dir: Path, exclude_dealers: set[str] | None = None) -> dict:
    """Build history + listing map from snapshots and state.json under data_dir.

    Paused dealers are excluded by default, using the same PAUSED_DEALERS set as the
    daily scraper, so the public seed does not keep those dealers' prices or listing ids.
    """
    if exclude_dealers is None:
        exclude_dealers = set(PAUSED_DEALERS)
    else:
        exclude_dealers = set(exclude_dealers)
    history_dir = data_dir / "history"
    state = load_permanent(data_dir / "state.json", {})
    dates, snap_ids = snapshot_listing_ids(history_dir)
    listing_map = listing_map_from_state(state, snap_ids, exclude_dealers=exclude_dealers)
    days = {}
    mapped_rows = 0
    unmapped_rows = 0
    paused_rows = 0
    models: set[str] = set()
    for date in dates:
        blob = load_permanent(history_dir / f"{date}.json", {})
        prices = blob.get("prices") if isinstance(blob, dict) else {}
        if not isinstance(prices, dict):
            prices = {}
        kept_prices = {
            lid: price for lid, price in prices.items()
            if isinstance(lid, str) and dealer_from_listing_id(lid) not in exclude_dealers
        }
        paused_rows += max(0, len(prices) - len(kept_prices))
        rows = observations_from_snapshot(kept_prices, listing_map)
        mapped_rows += len(rows)
        unmapped_rows += max(0, len(kept_prices) - len(rows))
        summary = summarize_observations(rows, exclude_dealers=exclude_dealers)
        days[date] = summary
        models.update(summary)
    history = {
        "_about": SEED_HISTORY_ABOUT,
        "generated": True,
        "updated": dates[-1] if dates else None,
        "days_backfilled": len(dates),
        "first_day": dates[0] if dates else None,
        "last_day": dates[-1] if dates else None,
        "missing_days": missing_days(dates),
        "models": len(models),
        "rows": sum(len(v) for v in days.values()),
        "mapped_listing_rows": mapped_rows,
        "unmapped_listing_rows": unmapped_rows,
        "paused_listing_rows_excluded": paused_rows,
        "listing_ids_in_snapshots": len(snap_ids),
        "listing_ids_mapped": len(listing_map),
        "paused_dealers_excluded": sorted(exclude_dealers),
        "days": days,
    }
    mapping = {
        "_about": SEED_MAP_ABOUT,
        "generated": True,
        "updated": dates[-1] if dates else None,
        "listing_ids_in_snapshots": len(snap_ids),
        "listing_ids_mapped": len(listing_map),
        "listings": {k: listing_map[k] for k in sorted(listing_map)},
    }
    return {"history": history, "map": mapping, "dates": dates}


def apply_daily(data_dir: Path, listings: list[dict], state: dict, today: str,
                seed_dir: Path | None = None, paused: set[str] | None = None) -> tuple[dict, dict]:
    """Merge seed + previous permanent files, record today, return (history, listing_map).

    state should be the pre-prune mapping so a listing last seen today is still recorded.
    Permanent files are never pruned.
    """
    if not _iso(today):
        raise ValueError(f"bad today: {today!r}")
    seed_dir = seed_dir if seed_dir is not None else SEED_DIR
    paused = set(PAUSED_DEALERS) if paused is None else set(paused)

    history = merge_history(unpack_history(load_permanent(data_dir / HISTORY_NAME, {})),
                            unpack_history(load_permanent(seed_dir / SEED_HISTORY_NAME, {})))
    listing_map = merge_listing_map(load_permanent(data_dir / MAP_NAME, {}),
                                    load_permanent(seed_dir / SEED_MAP_NAME, {}))

    # Keep every mapping we still know, including listings that will be pruned from state later.
    # Paused dealers are dropped from state after this write, so do not copy them into the public map.
    live_map = listing_map_from_state(state, exclude_dealers=paused)
    for x in listings or []:
        if isinstance(x, dict) and isinstance(x.get("id"), str) and model_key_ok(x.get("model_key")):
            if x.get("dealer_id") in paused:
                continue
            live_map[x["id"]] = x["model_key"]
    listing_map = merge_listing_map(listing_map, {"listings": live_map, "updated": today}, overwrite=True)
    listing_map["listings"] = {
        lid: mk for lid, mk in listing_map["listings"].items()
        if dealer_from_listing_id(lid) not in paused
    }
    listing_map["_about"] = MAP_ABOUT
    listing_map["updated"] = today

    history = catch_up_snapshots(data_dir, history, listing_map, paused, today)

    today_rows = observations_from_listings(listings, exclude_dealers=paused)
    today_summary = summarize_observations(today_rows)
    history = merge_history(history, {"days": {today: today_summary}, "updated": today}, overwrite_dates={today})
    history["_about"] = HISTORY_ABOUT
    history["updated"] = today
    # Drop seed-only metadata if a previous restore copied a seed-shaped file.
    for key in ("generated", "days_backfilled", "first_day", "last_day", "missing_days", "models",
                "rows", "mapped_listing_rows", "unmapped_listing_rows", "listing_ids_in_snapshots",
                "listing_ids_mapped", "paused_dealers_excluded"):
        history.pop(key, None)
        listing_map.pop(key, None)
    listing_map.pop("generated", None)
    listing_map.pop("paused_listing_rows_excluded", None)
    return history, listing_map


def last_history_date(history: dict | None) -> str | None:
    days = unpack_history(history)["days"]
    return max(days) if days else None


def catch_up_snapshots(data_dir: Path, history: dict, listing_map: dict, paused: set[str], today: str) -> dict:
    """Summarize snapshot days after the last stored history date, excluding today.

    Existing dates are left unchanged. Paused dealers are excluded, matching new daily rows.
    """
    last = last_history_date(history)
    history_dir = data_dir / "history"
    if not history_dir.is_dir():
        return history
    stored = set(unpack_history(history)["days"])
    id_map = _listings(listing_map)
    for path in sorted(history_dir.glob("????-??-??.json")):
        date = _iso(path.stem)
        if not date or date >= today:
            continue
        if last and date <= last:
            continue
        if date in stored:
            continue
        blob = load_permanent(path, {})
        prices = blob.get("prices") if isinstance(blob, dict) else {}
        if not isinstance(prices, dict):
            prices = {}
        rows = observations_from_snapshot(prices, id_map)
        summary = summarize_observations(rows, exclude_dealers=paused)
        history = merge_history(history, {"days": {date: summary}, "updated": date})
        stored.add(date)
    return history


def write_backfill(data_dir: Path, out_dir: Path, source_note: str = "") -> dict:
    result = backfill(data_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    history = result["history"]
    mapping = result["map"]
    if source_note:
        history["source"] = source_note
        mapping["source"] = source_note
    save(out_dir / SEED_HISTORY_NAME, pack_history(history), compact=True)
    save(out_dir / SEED_MAP_NAME, mapping, compact=True)
    return result


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    back = sub.add_parser("backfill", help="write seed files from snapshots and state.json")
    back.add_argument("--data", type=Path, default=DATA)
    back.add_argument("--out-dir", type=Path, default=SEED_DIR)
    back.add_argument("--source", default="")
    args = parser.parse_args(argv)
    if args.cmd == "backfill":
        result = write_backfill(args.data, args.out_dir, args.source)
        h = result["history"]
        print(json.dumps({
            "days_backfilled": h["days_backfilled"],
            "first_day": h["first_day"],
            "last_day": h["last_day"],
            "missing_days": h["missing_days"],
            "models": h["models"],
            "rows": h["rows"],
            "mapped_listing_rows": h["mapped_listing_rows"],
            "unmapped_listing_rows": h["unmapped_listing_rows"],
            "listing_ids_mapped": h["listing_ids_mapped"],
            "paused_listing_rows_excluded": h["paused_listing_rows_excluded"],
            "paused_dealers_excluded": h["paused_dealers_excluded"],
        }, indent=1))
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
