#!/usr/bin/env python3
"""실시간 모드용 로컬 CORS 프록시 (표준 라이브러리만 사용).

GenRank.com API v2는 CORS 헤더를 보내지 않아 브라우저가 직접 호출할 수 없습니다.
이 프록시는 127.0.0.1 에서만 대기하며, 웹앱이 보낸 본인 API 키를 그대로
https://www.genrank.com/api/v2 로 전달합니다.

사용법:
    python3 scripts/live_proxy.py                # 기본 포트 8787 (127.0.0.1만 바인딩)
    LIVE_PROXY_PORT=8788 python3 scripts/live_proxy.py
    GENRANK_API_KEY=grk_... python3 scripts/live_proxy.py   # 키를 페이지에 넣지 않을 때(선택)

보안:
  · 키는 요청 헤더 X-GenRank-Key(또는 환경변수)에서만 읽고, 기록·저장하지 않습니다.
    로그에는 경로와 상태 코드만 남깁니다.
  · 허용된 출처(이 앱의 GitHub Pages 주소, localhost/127.0.0.1의 모든 포트)만 CORS로 허용합니다.
    (LIVE_PROXY_ORIGINS 환경변수에 쉼표로 추가 가능)
  · GenRank API v2의 읽기 경로(아래 ALLOWED_ROOTS)로만 전달하며 다른 주소는 거부합니다.
  · GET만 처리합니다.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

UPSTREAM = "https://www.genrank.com/api/v2"
APP_ORIGINS = {"https://superkkam.github.io"}
ALLOWED_ROOTS = ("categories", "entities", "questions", "models", "runs", "methodology", "sources", "regions")
ALLOWED_PATH_RE = re.compile(r"^/api/(?:" + "|".join(ALLOWED_ROOTS) + r")(?:/[A-Za-z0-9._~%\-]+)*/?$")
EXPOSE_HEADERS = "Retry-After, X-RateLimit-Remaining, X-Quota-Remaining, X-Quota-Month-Remaining, X-GenRank-Stale"
PASS_HEADERS = ("Retry-After", "X-RateLimit-Remaining", "X-Quota-Remaining", "X-Quota-Month-Remaining", "X-GenRank-Stale")


def extra_origins():
    raw = os.environ.get("LIVE_PROXY_ORIGINS", "")
    return {o.strip().rstrip("/") for o in raw.split(",") if o.strip()}


def origin_allowed(origin: str) -> bool:
    if not origin:
        return True  # 브라우저가 아닌 로컬 도구(curl 등)는 Origin 헤더가 없음
    o = origin.rstrip("/")
    if o in APP_ORIGINS or o in extra_origins():
        return True
    parts = urlsplit(o)
    return parts.scheme in ("http", "https") and parts.hostname in ("localhost", "127.0.0.1", "::1")


class Handler(BaseHTTPRequestHandler):
    server_version = "GenRankLiveProxy/1.0"
    protocol_version = "HTTP/1.1"

    # ── 공통 ──
    def _cors(self, origin: str | None, preflight: bool = False):
        if origin and origin_allowed(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Expose-Headers", EXPOSE_HEADERS)
        if preflight:
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "X-GenRank-Key, Content-Type, Accept")
            self.send_header("Access-Control-Max-Age", "600")
            if self.headers.get("Access-Control-Request-Private-Network"):
                self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, status: int, obj: dict, origin: str | None, extra_headers: dict | None = None):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self._cors(origin)
        for k, v in (extra_headers or {}).items():
            if v is not None:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):  # 기본 로그를 경로+상태만 남기도록 단순화
        sys.stderr.write("[live-proxy] %s\n" % (fmt % args))

    # ── OPTIONS (CORS preflight, Private Network Access 포함) ──
    def do_OPTIONS(self):
        origin = self.headers.get("Origin")
        if origin and not origin_allowed(origin):
            self._send_json(403, {"error": "origin not allowed", "code": "ORIGIN_NOT_ALLOWED"}, origin)
            return
        self.send_response(204)
        self._cors(origin, preflight=True)
        self.send_header("Content-Length", "0")
        self.end_headers()

    # ── GET /health, GET /api/... ──
    def do_GET(self):
        origin = self.headers.get("Origin")
        if origin and not origin_allowed(origin):
            self._send_json(403, {"error": "origin not allowed", "code": "ORIGIN_NOT_ALLOWED"}, origin)
            return

        parts = urlsplit(self.path)
        path, query = parts.path, parts.query

        if path == "/health":
            self._send_json(200, {"ok": True, "service": "genrank-live-proxy", "upstream": UPSTREAM}, origin)
            return

        if not ALLOWED_PATH_RE.match(path) or ".." in path:
            self._send_json(400, {"error": "허용되지 않은 경로입니다. /api/categories, /api/entities 등 GenRank API v2 읽기 경로만 전달합니다.", "code": "BAD_PATH"}, origin)
            return

        key = (self.headers.get("X-GenRank-Key") or os.environ.get("GENRANK_API_KEY") or "").strip()
        if not key:
            self._send_json(401, {"error": "X-GenRank-Key 헤더(또는 GENRANK_API_KEY 환경변수)에 GenRank API 키가 필요합니다.", "code": "NO_KEY"}, origin)
            return
        if not key.startswith("grk_"):
            self._send_json(401, {"error": "GenRank API 키는 grk_ 로 시작해야 합니다.", "code": "INVALID_KEY_FORMAT"}, origin)
            return

        upstream_path = path[len("/api"):]  # '/categories?...'
        url = UPSTREAM + upstream_path + (("?" + query) if query else "")
        req = urllib.request.Request(url, headers={
            "Authorization": f"Bearer {key}",
            "Accept": "application/json",
            "User-Agent": "genrank-ai-6-minutes-live-proxy/1.0",
        })

        try:
            with urllib.request.urlopen(req, timeout=40) as res:
                body = res.read()
                headers = {h: res.headers.get(h) for h in PASS_HEADERS}
                self.send_response(res.status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self._cors(origin)
                for k, v in headers.items():
                    if v is not None:
                        self.send_header(k, v)
                self.end_headers()
                self.wfile.write(body)
        except urllib.error.HTTPError as e:
            body = e.read()
            ct = e.headers.get("Content-Type") or "application/json; charset=utf-8"
            self.send_response(e.code)
            self.send_header("Content-Type", ct)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self._cors(origin)
            for h in PASS_HEADERS:
                v = e.headers.get(h)
                if v is not None:
                    self.send_header(h, v)
            self.end_headers()
            self.wfile.write(body)
        except (urllib.error.URLError, TimeoutError) as e:
            self._send_json(503, {"error": f"GenRank.com 에 연결하지 못했습니다: {getattr(e, 'reason', e)}", "code": "PROXY_UPSTREAM_DOWN"}, origin)


def main():
    port = int(os.environ.get("LIVE_PROXY_PORT", "8787"))
    host = "127.0.0.1"
    httpd = ThreadingHTTPServer((host, port), Handler)
    print(f"GenRank 실시간 프록시가 http://{host}:{port} 에서 대기 중입니다. (종료: Ctrl+C)")
    print("브라우저에서 #/live 를 열고 본인 API 키를 입력하세요. 키는 기록·저장하지 않습니다.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n종료합니다.")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
