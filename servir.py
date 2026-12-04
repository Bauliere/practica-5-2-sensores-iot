from argparse import ArgumentParser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class ModuleHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}


if __name__ == "__main__":
    parser = ArgumentParser(description="Sirve la práctica 5.2 en localhost")
    parser.add_argument("--port", type=int, default=5500)
    args = parser.parse_args()
    path = Path(__file__).resolve().parent
    with ThreadingHTTPServer(("127.0.0.1", args.port), partial(ModuleHandler, directory=str(path))) as server:
        print(f"http://127.0.0.1:{args.port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
