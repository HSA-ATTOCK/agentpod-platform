# Serves a Next.js export (out/) at http://127.0.0.1:3000/__baba_base__/ like Baba does: /about -> about.html
import http.server, os, sys
ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "out")
class H(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        p = path.split("?")[0].split("#")[0]
        p = p[len("/__baba_base__"):] if p.startswith("/__baba_base__") else p
        f = os.path.join(ROOT, p.lstrip("/"))
        if not os.path.isfile(f) and os.path.isfile(f + ".html"): f += ".html"
        elif os.path.isdir(f): f = os.path.join(f, "index.html")
        return f
    def send_error(self, code, message=None, explain=None):
        # Unknown paths get the site's own 404.html with status 404, like Baba's hosting
        page = os.path.join(ROOT, "404.html")
        if code != 404 or not os.path.isfile(page):
            return super().send_error(code, message, explain)
        body = open(page, "rb").read()
        self.send_response(404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
http.server.ThreadingHTTPServer(("127.0.0.1", 3000), H).serve_forever()
