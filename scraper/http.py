"""Polite HTTP helper: robots.txt aware, per-host rate limiting, identifiable user agent.

TLS certificate verification stays on for every request. A robots.txt fetch that fails
with a TLS or network error, HTTP 429, a 5xx, or HTML instead of robots text skips that
dealer for the run. HTTP 401 or 403 stops the dealer. A plain 404 is treated as allow-all.
Authenticated eBay API calls pass check_robots=False and keep that exception.
"""
from __future__ import annotations

import email.utils
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser

UA = "UsedGlassBot/0.2 (+https://usedglass.ca/about/#bots)"
DEFAULT_DELAY = 2.0
CAMTEC_DELAY = 10.0
HOST_MIN_DELAY = {
    "www.camtecphoto.com": CAMTEC_DELAY,
    "camtecphoto.com": CAMTEC_DELAY,
}
RETRIES = 2          # transient network errors / 429 / 5xx only
BACKOFF = 10.0       # seconds, grows linearly per attempt
MAX_RETRY_AFTER = 60.0  # longer waits stop that dealer's run
SSL_CONTEXT = ssl.create_default_context()
_last: dict[str, float] = {}
_robots: dict[str, urllib.robotparser.RobotFileParser] = {}
_robots_skip: dict[str, str] = {}
_robots_stop: dict[str, str] = {}
_delays: dict[str, float] = {}


class RobotsSkip(Exception):
    """robots.txt could not be read reliably; skip this dealer for the run."""


class DealerStop(Exception):
    """Stop this dealer immediately (401/403, or Retry-After longer than we will wait)."""


def reset_state() -> None:
    """Clear per-process caches. Tests use this between cases."""
    _last.clear()
    _robots.clear()
    _robots_skip.clear()
    _robots_stop.clear()
    _delays.clear()


def tls_verification_enabled() -> bool:
    return SSL_CONTEXT.verify_mode == ssl.CERT_REQUIRED and SSL_CONTEXT.check_hostname is True


def _looks_like_html(text: str) -> bool:
    head = text.lstrip()[:200].lower()
    return head.startswith("<!doctype html") or head.startswith("<html") or "<html" in head[:80]


def _open(req: urllib.request.Request, timeout: int):
    return urllib.request.urlopen(req, timeout=timeout, context=SSL_CONTEXT)


def _robots_for(url: str) -> urllib.robotparser.RobotFileParser:
    p = urllib.parse.urlparse(url)
    base = f"{p.scheme}://{p.netloc}"
    if base in _robots_stop:
        raise DealerStop(_robots_stop[base])
    if base in _robots_skip:
        raise RobotsSkip(_robots_skip[base])
    if base not in _robots:
        rp = urllib.robotparser.RobotFileParser()
        robots_url = base + "/robots.txt"
        req = urllib.request.Request(robots_url, headers={"User-Agent": UA})
        try:
            with _open(req, timeout=20) as resp:
                raw = resp.read()
                ctype = (resp.headers.get("Content-Type") or "").lower()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                rp.parse([])
            elif e.code in (401, 403):
                msg = f"robots.txt HTTP {e.code} for {base}"
                _robots_stop[base] = msg
                raise DealerStop(msg) from e
            elif e.code == 429 or e.code >= 500:
                msg = f"robots.txt HTTP {e.code} for {base}"
                _robots_skip[base] = msg
                raise RobotsSkip(msg) from e
            else:
                msg = f"robots.txt HTTP {e.code} for {base}"
                _robots_skip[base] = msg
                raise RobotsSkip(msg) from e
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, ssl.SSLError) as e:
            msg = f"robots.txt fetch failed for {base}: {type(e).__name__}: {e}"
            _robots_skip[base] = msg
            raise RobotsSkip(msg) from e
        else:
            text = raw.decode("utf-8", "ignore")
            if "html" in ctype or _looks_like_html(text):
                msg = f"robots.txt returned HTML for {base}"
                _robots_skip[base] = msg
                raise RobotsSkip(msg)
            rp.parse(text.splitlines())
        _robots[base] = rp
        cd = rp.crawl_delay(UA) or rp.crawl_delay("*")
        host_floor = HOST_MIN_DELAY.get(p.netloc, 0)
        delay = max(DEFAULT_DELAY, host_floor, float(cd) if cd else 0)
        if delay > DEFAULT_DELAY or host_floor:
            _delays[p.netloc] = delay
        elif p.netloc in HOST_MIN_DELAY:
            _delays[p.netloc] = HOST_MIN_DELAY[p.netloc]
    return _robots[base]


def allowed(url: str) -> bool:
    return _robots_for(url).can_fetch(UA, url)


def _retry_after_seconds(err: urllib.error.HTTPError) -> float | None:
    raw = err.headers.get("Retry-After") if err.headers else None
    if not raw:
        return None
    raw = raw.strip()
    try:
        return max(0.0, float(raw))
    except ValueError:
        pass
    try:
        when = email.utils.parsedate_to_datetime(raw)
    except (TypeError, ValueError, OverflowError):
        return None
    if when is None:
        return None
    return max(0.0, when.timestamp() - time.time())


def fetch(url: str, data: bytes | None = None, headers: dict | None = None, check_robots: bool = True,
          timeout: int = 60) -> bytes:
    if check_robots and not allowed(url):
        raise PermissionError(f"robots.txt disallows {url}")
    host = urllib.parse.urlparse(url).netloc
    delay = max(DEFAULT_DELAY, HOST_MIN_DELAY.get(host, 0), _delays.get(host, 0))
    wait = delay - (time.time() - _last.get(host, 0))
    if wait > 0:
        time.sleep(wait)
    h = {"User-Agent": UA, "Accept": "*/*"}
    if data is not None:
        h["Content-Type"] = "application/x-www-form-urlencoded"
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=h)
    last_error: Exception | None = None
    for attempt in range(RETRIES + 1):
        try:
            with _open(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            last_error = e
            if e.code in (401, 403):
                raise DealerStop(f"HTTP {e.code} for {url}") from e
            if e.code in (429, 503):
                retry_after = _retry_after_seconds(e)
                if retry_after is not None and retry_after > MAX_RETRY_AFTER:
                    raise DealerStop(
                        f"HTTP {e.code} Retry-After {retry_after:.0f}s is too long for {url}"
                    ) from e
                if attempt == RETRIES:
                    raise
                time.sleep(retry_after if retry_after is not None else BACKOFF * (attempt + 1))
                continue
            # retry only "try again later" answers; a 404 is an answer, not a blip
            if e.code not in (429, 500, 502, 503, 504) or attempt == RETRIES:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, ssl.SSLError) as e:
            last_error = e
            if attempt == RETRIES:
                raise
        finally:
            _last[host] = time.time()
        time.sleep(BACKOFF * (attempt + 1))
    if last_error:
        raise last_error
    raise RuntimeError("unreachable")
