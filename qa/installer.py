"""Install in a disposable Compose project via the real interactive terminal."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import pexpect

ROOT = Path(__file__).resolve().parents[1]
ENGINES = ["sqlite", "postgres", "mysql", "mariadb"]


def fixture(engine, direct=False):
    # Never run against the developer's .env, ports, networks, or volumes.
    with tempfile.TemporaryDirectory(prefix="watch-install-") as tmp:
        folder = Path(tmp)
        for name in ("backend", "frontend", "deploy", "scripts"):
            shutil.copytree(ROOT / name, folder / name, ignore=shutil.ignore_patterns(
                ".env*", "node_modules", "dist", "data", "__pycache__", "*.sqlite*", "*.log"))
        for name in ("package.json", "package-lock.json", "compose.yaml", "Dockerfile", ".dockerignore", "install.sh"):
            shutil.copyfile(ROOT / name, folder / name)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        password = secrets.token_urlsafe(21)
        cfg = folder / ".env"
        env = {k: v for k, v in os.environ.items() if not k.startswith(("COMPOSE_", "DB_", "WATCH_"))
               and not k.endswith("_IMAGE")}
        env["COMPOSE_PROGRESS"] = "plain"
        if os.environ.get("QA_NODE_IMAGE"):
            env["WATCH_NODE_IMAGE"] = os.environ["QA_NODE_IMAGE"]

        def run(*args, **kwargs):
            return subprocess.run(args, cwd=folder, env=env, check=True, **kwargs)

        def wizard(first):
            child = pexpect.spawn("bash", ["install.sh"], cwd=tmp, encoding="utf-8", env=env, timeout=60)
            def answer(prompt, value=""):
                child.expect_exact(prompt)
                child.sendline(value)
            try:
                answer("English [1]", "2")
                if first:
                    answer("Choice [1]", "3")
                    answer("Loopback port on the server", str(port))
                    answer("Choice [1]", str(ENGINES.index(engine)+1))
                    if engine != "sqlite":
                        answer("Choice [1]")
                    answer("Enable FFmpeg quality conversion?", "n" if direct else "y")
                    answer("Admin username")
                    answer("Admin display name", "مدیر")
                    answer("blank to generate  ", password)
                    answer("Confirm password  ", password)
                answer("Proceed with these settings?")
                child.expect(pexpect.EOF, timeout=1450)
                output = child.before
                child.close()
                if child.exitstatus != 0:
                    raise RuntimeError(output[-1800:].replace(password, "[redacted]"))
                assert ("Admin login verified." if first else "Existing administrator preserved.") in output
            finally:
                if child.isalive():
                    child.close(force=True)

        def project():
            name = cfg.read_text().splitlines()[1].split("=", 1)[1]
            if not re.fullmatch("watch-[0-9a-f]{10}", name):
                raise ValueError("Invalid fixture name")
            return name

        def compose(*args):
            run("docker", "compose", "-p", project(), "-f", "compose.yaml", *args)

        def check(phase):
            run("node", str(ROOT / "qa/installation.mjs"), "--fixture", text=True,
                input=json.dumps({"password":password, "port":port, "phase":phase}))

        try:
            print("Fresh install", engine, flush=True)
            wizard(True)
            initial = cfg.read_bytes()
            assert password.encode() not in initial and cfg.stat().st_mode & 0o777 == 0o600
            assert ("WATCH_DB=" + engine + "\n").encode() in initial
            compose("exec", "-T", "watch", "sh", "-ec",
                    "test $(id -u) -ne 0 && test -w /data")
            if not direct:
                compose("exec", "-T", "watch", "sh", "-ec", "ffmpeg -version >/dev/null && ffprobe -version >/dev/null")
            check("first")
            print("Recreating containers and testing persistence", engine, flush=True)
            compose("down", "--timeout", "15")
            wizard(False)
            assert cfg.read_bytes() == initial
            check("resume")
            print("PASS", engine, flush=True)
        finally:
            if cfg.is_file():
                compose("down", "-v", "--rmi", "local", "--timeout", "15")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("engine", choices=ENGINES)
    parser.add_argument("--direct", action="store_true")
    args = parser.parse_args()
    fixture(args.engine, args.direct)
