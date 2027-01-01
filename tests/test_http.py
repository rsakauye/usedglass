import ssl
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock
from urllib.error import URLError

from scraper import http


class _Ok(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"User-agent: *\nAllow: /\n")

    def log_message(self, *_args):
        return


def _serve(context):
    httpd = HTTPServer(("127.0.0.1", 0), _Ok)
    httpd.socket = context.wrap_socket(httpd.socket, server_side=True)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd


def _self_signed(tmpdir: Path, cn: str, days: int = 1) -> tuple[Path, Path]:
    key, cert = tmpdir / "key.pem", tmpdir / "cert.pem"
    import subprocess
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
         "-keyout", str(key), "-out", str(cert), "-days", str(days), "-subj", f"/CN={cn}"],
        check=True, capture_output=True,
    )
    return key, cert


class TlsVerificationTests(unittest.TestCase):
    def test_verification_stays_on(self):
        self.assertTrue(http.tls_verification_enabled())
        self.assertEqual(http.SSL_CONTEXT.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(http.SSL_CONTEXT.check_hostname)

    def test_wrong_hostname_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            key, cert = _self_signed(Path(tmp), "wrong.example")
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(cert, key)
            httpd = _serve(ctx)
            try:
                url = f"https://127.0.0.1:{httpd.server_address[1]}/robots.txt"
                with self.assertRaises((URLError, ssl.SSLError, OSError)):
                    http.fetch(url, check_robots=False, timeout=5)
            finally:
                httpd.shutdown()

    def test_untrusted_certificate_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            key, cert = _self_signed(Path(tmp), "localhost")
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(cert, key)
            httpd = _serve(ctx)
            try:
                url = f"https://localhost:{httpd.server_address[1]}/"
                with self.assertRaises((URLError, ssl.SSLError, OSError)):
                    http.fetch(url, check_robots=False, timeout=5)
            finally:
                httpd.shutdown()


class RobotsAndRateTests(unittest.TestCase):
    def setUp(self):
        http.reset_state()

    def tearDown(self):
        http.reset_state()

    def test_default_delay_is_at_least_two_seconds(self):
        self.assertGreaterEqual(http.DEFAULT_DELAY, 2.0)
        self.assertGreaterEqual(http.CAMTEC_DELAY, 10.0)
        self.assertGreaterEqual(http.HOST_MIN_DELAY["www.camtecphoto.com"], 10.0)

    def test_robots_404_allows(self):
        err = http.urllib.error.HTTPError("https://example.test/robots.txt", 404, "no", hdrs=None, fp=None)
        with mock.patch.object(http, "_open", side_effect=err):
            self.assertTrue(http.allowed("https://example.test/products.json"))

    def test_robots_html_skips_dealer(self):
        resp = mock.MagicMock()
        resp.read.return_value = b"<!DOCTYPE html><html><body>nope</body></html>"
        resp.headers = {"Content-Type": "text/html"}
        resp.__enter__.return_value = resp
        resp.__exit__.return_value = False
        with mock.patch.object(http, "_open", return_value=resp):
            with self.assertRaises(http.RobotsSkip):
                http.allowed("https://example.test/products.json")

    def test_robots_403_stops_dealer(self):
        err = http.urllib.error.HTTPError("https://example.test/robots.txt", 403, "no", hdrs=None, fp=None)
        with mock.patch.object(http, "_open", side_effect=err):
            with self.assertRaises(http.DealerStop):
                http.allowed("https://example.test/products.json")

    def test_robots_network_error_skips_dealer(self):
        with mock.patch.object(http, "_open", side_effect=URLError("timed out")):
            with self.assertRaises(http.RobotsSkip):
                http.allowed("https://example.test/products.json")

    def test_fetch_403_stops_immediately(self):
        err = http.urllib.error.HTTPError("https://example.test/x", 403, "no", hdrs=None, fp=None)
        with mock.patch.object(http, "allowed", return_value=True), \
                mock.patch.object(http, "_open", side_effect=err), \
                mock.patch.object(http.time, "sleep"):
            with self.assertRaises(http.DealerStop):
                http.fetch("https://example.test/x")

    def test_long_retry_after_stops_dealer(self):
        hdrs = {"Retry-After": "120"}
        err = http.urllib.error.HTTPError("https://example.test/x", 429, "slow", hdrs=hdrs, fp=None)
        with mock.patch.object(http, "allowed", return_value=True), \
                mock.patch.object(http, "_open", side_effect=err), \
                mock.patch.object(http.time, "sleep"):
            with self.assertRaises(http.DealerStop):
                http.fetch("https://example.test/x")


if __name__ == "__main__":
    unittest.main()
