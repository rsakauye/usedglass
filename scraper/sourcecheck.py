"""Monthly robots.txt and terms-page check.

Fetches only each source's public robots.txt and terms (or promo) page.
robots.txt copies may be saved under docs/source-snapshots/. Terms pages are
not stored: index.json keeps the URL, fetch date, HTTP status, and a SHA-256 of
normalized visible text. It never requests listing pages, feeds, or any other
dealer URL.

Usage:
    python -m scraper.sourcecheck           # compare and print a report
    python -m scraper.sourcecheck --save    # refresh robots copies and index hashes
"""
from __future__ import annotations

import datetime as dt
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from .http import SSL_CONTEXT, UA

ROOT = Path(__file__).resolve().parent.parent
SNAP = ROOT / "docs" / "source-snapshots"
DELAY_S = 2.0

# Each entry fetches exactly two public pages: robots.txt and the terms or promo page.
SOURCES = [
    {"id": "thecamerastore", "robots": "https://thecamerastore.com/robots.txt",
     "terms": "https://thecamerastore.com/policies/terms-of-service"},
    {"id": "mcbain", "robots": "https://www.mcbaincamera.com/robots.txt",
     "terms": "https://www.mcbaincamera.com/terms.php"},
    {"id": "beauphoto", "robots": "https://www.beauphoto.com/robots.txt",
     "terms": "https://www.beauphoto.com/terms-and-conditions/"},
    {"id": "downtowncamera", "robots": "https://downtowncamera.com/robots.txt",
     "terms": "https://downtowncamera.com/terms-conditions"},
    {"id": "gosselin", "robots": "https://gosselinphoto.ca/robots.txt",
     "terms": "https://gosselinphoto.ca/policies/terms-of-service"},
    {"id": "camtec", "robots": "https://www.camtecphoto.com/robots.txt",
     "terms": "https://www.camtecphoto.com/en/privacy-policy"},
    {"id": "plotcamera", "robots": "https://www.plotcamera.com/robots.txt",
     "terms": "https://www.plotcamera.com/policies/terms-of-service"},
    {"id": "cameratraders", "robots": "https://www.camera-traders.com/robots.txt",
     "terms": "https://www.camera-traders.com/policies/terms-of-service"},
    {"id": "maplecamera", "robots": "https://maplecameraco.com/robots.txt",
     "terms": "https://maplecameraco.com/policies/terms-of-service"},
    {"id": "cameratrading", "robots": "https://cameratradingcompany.com/robots.txt",
     "terms": "https://cameratradingcompany.com/pages/terms-of-use"},
    {"id": "cameracanada", "robots": "https://www.cameracanada.com/robots.txt",
     "terms": "https://www.cameracanada.com/legal.aspx"},
    {"id": "canon-promo", "robots": "https://www.canoncreatorlab.ca/robots.txt",
     "terms": "https://www.canoncreatorlab.ca/offers/"},
    {"id": "fujifilm-promo", "robots": "https://www.fujifilm-x.com/robots.txt",
     "terms": "https://www.fujifilm-x.com/en-ca/promotions/"},
    {"id": "nikon-promo", "robots": "https://en.nikon.ca/robots.txt",
     "terms": "https://en.nikon.ca/content/rebate-program"},
]


def allowed_urls() -> set[str]:
    urls = set()
    for row in SOURCES:
        urls.add(row["robots"])
        urls.add(row["terms"])
    return urls


def normalize(text: str) -> str:
    """Stable comparison text. HTML pages keep visible text only, so scripts and tokens do not churn."""
    raw = text.replace("\r\n", "\n").replace("\r", "\n")
    head = raw.lstrip()[:200].lower()
    if head.startswith("<!doctype html") or head.startswith("<html") or "<html" in head:
        raw = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", raw, flags=re.S | re.I)
        raw = re.sub(r"<[^>]+>", " ", raw)
        raw = html.unescape(raw)
        raw = re.sub(r"\s+", " ", raw)
        raw = raw.replace("\u2014", " - ").replace("\u2013", "-")
        return raw.strip() + "\n"
    lines = [ln.rstrip() for ln in raw.split("\n")]
    return "\n".join(lines).strip() + "\n"


def digest(text: str) -> str:
    return hashlib.sha256(normalize(text).encode("utf-8")).hexdigest()


def fetch_page(url: str) -> tuple[str, str]:
    """Return (status, body). status is 'ok' or an error label. TLS verification stays on."""
    if url not in allowed_urls():
        raise ValueError(f"refusing to fetch a URL outside the monthly check list: {url}")
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/plain,text/html,*/*"})
    try:
        with urllib.request.urlopen(req, timeout=30, context=SSL_CONTEXT) as resp:
            raw = resp.read()
            return "ok", raw.decode("utf-8", "ignore")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore") if e.fp else ""
        return f"http {e.code}", body
    except Exception as e:
        return f"{type(e).__name__}: {e}", ""


def snapshot_path(source_id: str, kind: str) -> Path:
    if kind != "robots":
        raise ValueError("only robots.txt snapshots are stored as files")
    return SNAP / f"{source_id}-robots.txt"


def load_index() -> dict:
    path = SNAP / "index.json"
    if not path.exists():
        return {}
    return json.loads(path.read_text())


def live_text(status: str, body: str) -> str:
    return normalize(body) if status == "ok" else f"FETCH {status}\n"


def compare(fetcher=fetch_page) -> list[dict]:
    """Compare live pages with saved robots copies and terms hashes. fetcher(url) -> (status, body)."""
    changes = []
    index = load_index()
    for row in SOURCES:
        for kind in ("robots", "terms"):
            url = row[kind]
            status, body = fetcher(url)
            if fetcher is fetch_page:
                time.sleep(DELAY_S)
            live = live_text(status, body)
            key = f"{row['id']}-{kind}"
            saved = index.get(key) or {}
            saved_date = saved.get("fetched") or "the saved check"
            if kind == "robots":
                path = snapshot_path(row["id"], "robots")
                if not path.exists():
                    changes.append({"id": row["id"], "kind": kind, "url": url, "change": "missing saved copy",
                                    "status": status, "since": saved_date})
                elif normalize(path.read_text()) != live:
                    changes.append({"id": row["id"], "kind": kind, "url": url, "change": "changed",
                                    "status": status, "since": saved_date})
            else:
                saved_hash = saved.get("sha256")
                if not saved_hash:
                    changes.append({"id": row["id"], "kind": kind, "url": url, "change": "missing saved hash",
                                    "status": status, "since": saved_date})
                elif saved_hash != digest(live):
                    changes.append({"id": row["id"], "kind": kind, "url": url, "change": "changed",
                                    "status": status, "since": saved_date})
    return changes


def save_snapshots(fetcher=fetch_page, fetched: str | None = None) -> None:
    SNAP.mkdir(parents=True, exist_ok=True)
    for leftover in SNAP.glob("*-terms.txt"):
        leftover.unlink()
    day = fetched or dt.datetime.now(dt.timezone.utc).date().isoformat()
    index = {}
    for row in SOURCES:
        for kind in ("robots", "terms"):
            url = row[kind]
            status, body = fetcher(url)
            if fetcher is fetch_page:
                time.sleep(DELAY_S)
            text = live_text(status, body)
            if kind == "robots":
                snapshot_path(row["id"], "robots").write_text(text)
            index[f"{row['id']}-{kind}"] = {
                "url": url,
                "fetched": day,
                "status": status,
                "sha256": digest(text),
            }
    (SNAP / "index.json").write_text(json.dumps(index, indent=1) + "\n")


def report(changes: list[dict]) -> str:
    if not changes:
        return "Monthly source check: robots.txt copies and terms hashes match the saved index."
    lines = ["Monthly source check: pages changed or could not be compared.", ""]
    for c in changes:
        if c["kind"] == "terms":
            lines.append(f"- {c['url']} changed since {c.get('since') or 'the saved check'}")
        else:
            lines.append(f"- {c['url']} {c['change']} since {c.get('since') or 'the saved check'}")
    lines += ["", "Review the live pages before changing dealer status. This check fetched only robots.txt and the terms or promo page."]
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    if argv == ["--save"]:
        save_snapshots()
        print(f"saved robots copies and index hashes under {SNAP}")
        return 0
    changes = compare()
    text = report(changes)
    print(text)
    out = os.environ.get("SOURCECHECK_OUT")
    if out:
        Path(out).write_text(json.dumps({"changes": changes, "report": text}, indent=1) + "\n")
    return 1 if changes else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
