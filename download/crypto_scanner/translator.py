"""
ماژول ترجمه رایگان (بدون کلید API) — سازگار با GitHub Actions
Free translation module (no API keys) — CI-safe replacement for the z-ai CLI path.

The previous implementation relied on the `z-ai` CLI which only exists in the
local sandbox, so on GitHub Actions every translation failed silently and
`news.title_fa` stayed NULL. This module uses two keyless free endpoints:

1. Google translate "gtx" endpoint (primary)  — translate.googleapis.com
2. MyMemory public API (fallback)             — api.mymemory.translated.net

Design rules:
- Returns None on failure (honest failure — caller stores NULL, never fake data).
- Skips text that is already Persian (no double-translation).
- Small in-process cache to avoid re-translating identical titles.
- Bounded timeout + retries so the news scan never blows the CI timeout.
"""
import logging
import re
import time
import urllib.parse
import urllib.request
import json
from typing import Dict, Optional

logger = logging.getLogger(__name__)

# \u0600–\u06FF = Arabic block that covers Persian letters (پ چ ژ گ ی ک ...)
_PERSIAN_RE = re.compile(r"[\u0600-\u06FF]")
_CACHE: Dict[str, Optional[str]] = {}
_LAST_REQUEST_TS = 0.0
_MIN_INTERVAL = 0.25  # seconds between outbound requests (politeness)


def _throttle() -> None:
    global _LAST_REQUEST_TS
    elapsed = time.time() - _LAST_REQUEST_TS
    if elapsed < _MIN_INTERVAL:
        time.sleep(_MIN_INTERVAL - elapsed)
    _LAST_REQUEST_TS = time.time()


def _http_get_json(url: str, timeout: float = 10.0):
    """GET a URL and parse JSON. Uses stdlib so no extra deps are needed."""
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) MarketPlus/3.0",
            "Accept": "application/json,text/plain,*/*",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def is_persian(text: str) -> bool:
    """True if the text already contains Persian/Arabic-script letters."""
    return bool(_PERSIAN_RE.search(text or ""))


def _translate_gtx(text: str) -> Optional[str]:
    """Google translate public gtx endpoint (no key)."""
    _throttle()
    url = (
        "https://translate.googleapis.com/translate_a/single"
        "?client=gtx&sl=en&tl=fa&dt=t&q=" + urllib.parse.quote(text)
    )
    data = _http_get_json(url, timeout=10.0)
    if not isinstance(data, list) or not data or not isinstance(data[0], list):
        return None
    # data[0] = list of [translated_chunk, original, ...] segments
    parts = []
    for seg in data[0]:
        if isinstance(seg, list) and seg and isinstance(seg[0], str):
            parts.append(seg[0])
    joined = "".join(parts).strip()
    return joined or None


def _translate_mymemory(text: str) -> Optional[str]:
    """MyMemory public API (no key, fallback)."""
    _throttle()
    url = (
        "https://api.mymemory.translated.net/get?q="
        + urllib.parse.quote(text[:500])
        + "&langpair=en|fa"
    )
    data = _http_get_json(url, timeout=10.0)
    translated = (data.get("responseData") or {}).get("translatedText")
    if isinstance(translated, str) and translated.strip():
        # MyMemory sometimes echoes error strings — reject obvious ones
        bad = ("MYMEMORY WARNING", "QUERY LENGTH LIMIT", "INVALID")
        if not any(b in translated.upper() for b in bad):
            return translated.strip()
    return None


def translate_to_farsi(text: str, retries: int = 2) -> Optional[str]:
    """
    ترجمه متن انگلیسی به فارسی. در صورت شکست None برمی‌گرداند (نه داده جعلی).
    Translate English text to Farsi. Returns None on failure (never fake data).
    """
    if not text or not text.strip():
        return None
    text = text.strip()
    if is_persian(text):
        return text  # already Persian — nothing to do
    if len(text) > 4500:
        text = text[:4500]

    if text in _CACHE:
        return _CACHE[text]

    providers = (_translate_gtx, _translate_mymemory)
    for attempt in range(retries):
        for provider in providers:
            try:
                result = provider(text)
                if result and is_persian(result):
                    _CACHE[text] = result
                    return result
            except Exception as e:
                logger.debug(f"translate provider {provider.__name__} failed: {e}")
        if attempt < retries - 1:
            time.sleep(1.0)

    _CACHE[text] = None  # negative cache — do not hammer failing providers
    logger.warning("translate_to_farsi failed for: %s", text[:60])
    return None


# Backwards-compatible alias used by news_agent
translate_fa = translate_to_farsi
