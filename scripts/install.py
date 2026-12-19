"""Interactive server installer. Run via install.sh in the project root."""
import base64
import getpass
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
ENV = ROOT / ".env"
MARKER = "# Watch Together installer v1"
IMAGES = {"node": "node:24-bookworm-slim", "postgres": "postgres:17-alpine",
          "mysql": "mysql:8.4", "mariadb": "mariadb:11.4", "caddy": "caddy:2-alpine"}
ENGINES = ["sqlite", "postgres", "mysql", "mariadb"]
FA = True


def t(fa, en):
    return fa if FA else en


def ask(label, default="", valid=bool, message=None):
    while True:
        value = input(f"{label} [{default}] " if default else f"{label}  ").strip() or default
        if valid(value):
            return value
        print(message or t("مقدار معتبر نیست. دوباره وارد کن.", "Invalid value. Please try again."))


def menu(title, labels, default="1"):
    print("\n" + title)
    for i, label in enumerate(labels, 1):
        print(f"  {i}) {label}")
    return int(ask(t("انتخاب", "Choice"), default, lambda n: n in map(str, range(1, len(labels)+1))))


def confirm(title, default=True):
    return ask(title, "Y" if default else "n",
               lambda s: s.lower() in ("y", "yes", "n", "no", "بله", "خیر")).lower() in ("y", "yes", "بله")


def hostname(host):
    return len(host) <= 253 and all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", part)
                                     for part in host.split("."))


def domain(host):
    return hostname(host) and "." in host and not host.split(".")[-1].isdigit()


def db_host(host):
    try:
        ip = ipaddress.ip_address(host)
        return not (ip.is_loopback or ip.is_unspecified)
    except ValueError:
        return hostname(host) and host.lower() != "localhost" and not re.fullmatch(r"[0-9.]+", host)


def available(port, public=False, udp=False):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM if udp else socket.SOCK_STREAM) as probe:
        try:
            probe.bind(("0.0.0.0" if public else "127.0.0.1", port))
            return True
        except OSError:
            return False


def port_number(s, minimum=1):
    return bool(re.fullmatch("[0-9]{1,5}", s)) and minimum <= int(s) <= 65535


def web(cfg, profiles):
    while True:
        mode = menu(t("سایت چطور در دسترس باشه؟", "How should people reach the server?"), [
            t("دامنه و HTTPS خودکار با Caddy", "Dedicated domain with automatic HTTPS via Caddy"),
            t("پشت وب‌سرور HTTPS موجود، مثل Nginx", "Behind an existing HTTPS reverse proxy"),
            t("بدون دامنه، دسترسی خصوصی با تونل SSH", "Private access through an SSH tunnel")])
        if mode != 1 or (available(80, True) and available(443, True) and available(443, True, True)):
            break
        print(t("پورت ۸۰ یا ۴۴۳ در دسترس نیست. گزینهٔ ۲ یا ۳ رو انتخاب کن.",
                "Ports 80 or 443 unavailable. Choose option 2 or 3."))
    if mode == 1:
        profiles.append("https")
        print(t("DNS دامنه باید به این سرور اشاره کنه و پورت‌های ۸۰ و ۴۴۳ باز باشن.",
                "Point DNS here and open ports 80 and 443."))
    if mode != 3:
        site = ask(t("دامنه بدون مسیر، مثل watch.example.org", "Domain only, e.g. watch.example.org"),
                   valid=domain).lower()
        cfg.update(SITE_DOMAIN=site, PUBLIC_ORIGIN="https://" + site, TRUST_PROXY="1")
    default = next((str(p) for p in range(3407, 3507) if available(p)), "")
    port = ask(t("پورت داخلی برنامه روی سرور", "Loopback port on the server"), default,
               lambda x: port_number(x, 1024) and available(int(x)),
               t("پورت آزاد از ۱۰۲۴ تا ۶۵۵۳۵ وارد کن.", "Choose a free port from 1024 to 65535."))
    cfg["APP_PORT"] = str(int(port))
    if mode == 3:
        cfg.update(PUBLIC_ORIGIN="http://localhost:" + cfg["APP_PORT"], TRUST_PROXY="0")


def database(cfg, profiles):
    engine = ENGINES[menu(t("دیتابیس رو انتخاب کن", "Select database"),
                          [t("SQLite، داخلی و بدون سرویس جدا", "SQLite, built in"),
                           "PostgreSQL", "MySQL", "MariaDB"])-1]
    cfg["WATCH_DB"] = engine
    if engine == "sqlite":
        return
    port = "5432" if engine == "postgres" else "3306"
    mode = menu(t("دیتابیس چطور راه‌اندازی بشه؟", "Database setup"), [
        t("نصب خودکار در کانتینر اختصاصی با فضای ذخیرهٔ دائمی", "Install a dedicated container with persistent storage"),
        t("اتصال به دیتابیس موجود", "Connect to an existing database")])
    if mode == 1:
        profiles.append(engine)
        cfg.update(DB_HOST=engine, DB_PORT=port, DB_NAME="watch_together", DB_USER="watch_together",
                   DB_PASSWORD=secrets.token_hex(24), DB_ROOT_PASSWORD=secrets.token_hex(32), DB_TLS="0")
        return
    print(t("یک دیتابیس اختصاصی با اجازهٔ ساخت جدول لازم است. برای میزبان Docker از host.docker.internal استفاده کن.",
            "Use a dedicated database with CREATE privileges. For the Docker host use host.docker.internal."))
    host = ask(t("آدرس سرور دیتابیس", "Database host"), valid=db_host)
    port = ask(t("پورت دیتابیس", "Database port"), port, port_number)
    name = ask(t("نام دیتابیس", "Database name"), "watch_together", re.compile(r"[\w.-]{1,63}", re.ASCII).fullmatch)
    user = ask(t("کاربر دیتابیس", "Database user"), "watch_together", re.compile(r"[\w.@-]{1,63}", re.ASCII).fullmatch)
    password = ""
    while not password:
        password = getpass.getpass(t("رمز دیتابیس  ", "Database password  "))
    tls = confirm(t("اتصال TLS با بررسی گواهی؟", "Use TLS and verify the certificate?"))
    cfg.update(DB_HOST=host, DB_PORT=str(int(port)), DB_NAME=name, DB_USER=user,
               DB_PASSWORD_B64=base64.b64encode(password.encode()).decode(), DB_TLS=str(int(tls)))


def administrator():
    username = ask(t("نام کاربری مدیر", "Admin username"), "admin",
                   re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}").fullmatch,
                   t("۳ تا ۳۲ کاراکتر انگلیسی، با حرف یا عدد شروع کن.", "Use 3–32 characters, starting with a letter or digit.")).lower()
    name = ask(t("نام نمایشی مدیر", "Admin display name"), username,
               lambda s: len(s.encode("utf-16-le")) <= 100 and not s.startswith("-"))
    while True:
        pw = getpass.getpass(t("رمز مدیر، حداقل ۱۲ کاراکتر، خالی برای ساخت خودکار  ",
                               "Admin password, 12+ characters, blank to generate  "))
        if not pw:
            return username, name, secrets.token_urlsafe(21), True
        if len(pw) >= 12 and len(pw.encode()) <= 72:
            if pw == getpass.getpass(t("تکرار رمز  ", "Confirm password  ")):
                return username, name, pw, False
        print(t("رمزها باید یکی باشن، حداقل ۱۲ کاراکتر و حداکثر ۷۲ بایت.",
                "Passwords must match, at least 12 characters and at most 72 bytes."))


def configure():
    cfg = {"COMPOSE_PROJECT_NAME": "watch-" + secrets.token_hex(5)}
    profiles = []
    # Optional trusted Node 24 Debian base, e.g. on a private registry with FFmpeg preinstalled.
    override = os.environ.get("WATCH_NODE_IMAGE")
    if override:
        if not re.fullmatch(r"[a-z0-9][a-zA-Z0-9._/@:-]{1,250}", override):
            raise ValueError("Invalid WATCH_NODE_IMAGE")
        cfg["NODE_IMAGE"] = override
        print("Node image", override)
    web(cfg, profiles)
    database(cfg, profiles)
    cfg["WATCH_TRANSCODE"] = str(int(confirm(t("تبدیل کیفیت با FFmpeg فعال باشه؟ مصرف CPU بیشتر می‌شه.",
                                              "Enable FFmpeg quality conversion? Uses more CPU."))))
    if profiles:
        cfg["COMPOSE_PROFILES"] = ",".join(profiles)
    return cfg


def save_config(cfg):
    # Publish a complete, private file without overwriting an existing installation.
    with tempfile.NamedTemporaryFile(mode="w", dir=ROOT, prefix=".install-", encoding="utf-8") as file:
        print(MARKER, file=file)
        for key, value in cfg.items():
            if "\n" in value or "\r" in value:
                raise ValueError("Invalid configuration")
            print(key + "=" + value, file=file)
        file.flush()
        os.fsync(file.fileno())
        os.link(file.name, ENV)


def load_config():
    if ENV.is_symlink() or not ENV.is_file():
        raise ValueError("Expected a regular .env file")
    lines = ENV.read_text(encoding="utf-8").splitlines()
    if not lines or lines[0] != MARKER:
        raise ValueError(t("فایل .env موجود متعلق به نصب‌کننده نیست. تغییری نکرد.",
                           "Existing .env is not managed by this installer. Left unchanged."))
    cfg = dict(line.split("=", 1) for line in lines if "=" in line and not line.startswith("#"))
    if (cfg.get("WATCH_DB") not in ENGINES or not port_number(cfg.get("APP_PORT", ""), 1024)
            or not re.fullmatch("watch-[a-f0-9]{10}", cfg.get("COMPOSE_PROJECT_NAME", ""))):
        raise ValueError("Check WATCH_DB, APP_PORT and COMPOSE_PROJECT_NAME in .env")
    expected = ("https://" + cfg["SITE_DOMAIN"] if domain(cfg.get("SITE_DOMAIN", ""))
                else "http://localhost:" + cfg["APP_PORT"])
    if cfg.get("PUBLIC_ORIGIN") != expected:
        raise ValueError("Check PUBLIC_ORIGIN and SITE_DOMAIN in .env")
    ENV.chmod(0o600)
    return cfg


def docker(*args, capture=False, data=None, check=True, timeout=None):
    # Avoid overriding the selected stack with database credentials or profiles from the shell.
    env = {k: v for k, v in os.environ.items() if not k.startswith(
        ("COMPOSE_", "DB_", "WATCH_", "VOICE_", "CCLOUD_")) and k not in
        ("APP_PORT", "SITE_DOMAIN", "PUBLIC_ORIGIN", "TRUST_PROXY") and not k.endswith("_IMAGE")}
    return subprocess.run(["docker", *args], cwd=ROOT, check=check, env=env, text=True, input=data, timeout=timeout,
                          stdout=subprocess.PIPE if capture else None,
                          stderr=subprocess.PIPE if not check else None)


def compose(*args, **kwargs):
    return docker("compose", "--env-file", ".env", "-f", "compose.yaml", *args, **kwargs)


def images(cfg, profiles):
    components = ["node"]
    if cfg["WATCH_DB"] in profiles:
        components.append(cfg["WATCH_DB"])
    if "https" in profiles:
        components.append("caddy")
    for component in components:
        key = component.upper() + "_IMAGE"
        official = IMAGES[component]
        candidates = [cfg[key]] if cfg.get(key) else [official, "public.ecr.aws/docker/library/" + official]
        image = next((name for name in candidates if docker(
            "image", "inspect", name, capture=True, check=False).returncode == 0), None)
        if not image:
            for name in candidates * 2:
                print(t("دریافت تصویر", "Downloading"), name, flush=True)
                try:
                    if docker("pull", name, check=False, timeout=600).returncode == 0:
                        image = name
                        break
                except subprocess.TimeoutExpired:
                    print(t("زمان دریافت تمام شد.", "Download timed out."))
        if not image:
            raise RuntimeError(t("دریافت تصویر ناموفق بود. اتصال به مخزن رو بررسی کن.",
                                 "Image pull failed. Check registry access.") + " " + key)
        if image != candidates[0]:
            # Preserve the selected mirror for later compose commands and retries.
            with ENV.open("a", encoding="utf-8") as f:
                print(f"\n{key}={image}", file=f)
            cfg[key] = image


def cli(*args, password=None):
    return compose("exec", "-T", "watch", "node", "backend/dist/cli.js", *args,
                   capture=True, data=None if password is None else password + "\n").stdout.strip()


def health(url, attempts):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(attempts):
        try:
            with opener.open(url + "/watch/api/health", timeout=3) as response:
                if response.status == 200 and json.loads(response.read(512)).get("ok") is True:
                    return True
        except (OSError, ValueError, AttributeError):
            pass
        time.sleep(2)
    return False


def build_app(cfg):
    try:
        compose("build", "watch")
    except subprocess.CalledProcessError:
        if cfg.get("WATCH_TRANSCODE") != "1":
            raise
        print(t("ساخت تصویر کامل نشد. اگر مشکل دانلود FFmpeg بود، می‌تونی پخش مستقیم رو انتخاب کنی.",
                "Build failed. If FFmpeg could not download, you can retry in direct playback mode."))
        if not confirm(t("دوباره بدون تبدیل کیفیت بسازم؟", "Retry without quality conversion?"), False):
            raise
        # Commit the preference only after the alternative build succeeds.
        compose("build", "--build-arg", "WATCH_TRANSCODE=0", "watch")
        old = ENV.read_text(encoding="utf-8")
        new = re.sub(r"^WATCH_TRANSCODE=1$", "WATCH_TRANSCODE=0", old, flags=re.MULTILINE)
        if old == new:
            raise ValueError("Check WATCH_TRANSCODE in .env")
        with tempfile.NamedTemporaryFile(mode="w", dir=ROOT, prefix=".install-", encoding="utf-8", delete=False) as file:
            file.write(new)
            file.flush()
            os.fsync(file.fileno())
        os.replace(file.name, ENV)
        cfg["WATCH_TRANSCODE"] = "0"


def install(cfg, admin=None):
    profiles = cfg.get("COMPOSE_PROFILES", "").split(",")
    engine = cfg["WATCH_DB"]
    compose("config", "--quiet")
    images(cfg, profiles)
    # Build first so an interrupted download does not stop any existing services.
    build_app(cfg)
    up = ("up", "-d", "--wait", "--wait-timeout", "240", "--no-build")
    if engine in profiles:
        compose(*up, engine)
    compose(*up, "watch")
    if not health("http://127.0.0.1:" + cfg["APP_PORT"], 5):
        raise RuntimeError(t("بررسی سلامت برنامه ناموفق بود.", "The local health check failed."))
    status = cli("admin-status")
    if status == "empty":
        username, name, password, generated = admin or administrator()
        outcome = cli("bootstrap", username, name, password=password)
        if outcome != "Administrator created.":
            raise RuntimeError("Could not confirm administrator creation. Check admin-status.")
        print(t("حساب مدیر ساخته شد", "Admin created"), username, flush=True)
        if generated:
            print(t("رمز مدیر، همین حالا ذخیره کن", "Save this admin password now"), password, flush=True)
        # Test login against the local app, even if public DNS isn't ready yet.
        check = """let password='';
        process.stdin.setEncoding('utf8');
        for await(const part of process.stdin) password+=part;
        const r=await fetch('http://127.0.0.1:3407/watch/api/login', {
          method:'POST', headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json'},
          body:JSON.stringify({username:process.argv[1],password}),signal:AbortSignal.timeout(10000)});
        if (!r.ok || (await r.json()).user?.role!=='admin') process.exit(1);
        await fetch('http://127.0.0.1:3407/watch/api/logout',{method:'POST',
          headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',
          Cookie:r.headers.get('set-cookie').split(';')[0]},body:'{}'});"""
        compose("exec", "-T", "watch", "node", "--input-type=module", "-e", check, username, data=password)
        print(t("ورود مدیر تأیید شد.", "Admin login verified."))
    elif status == "present":
        print(t("حساب مدیر قبلی حفظ شد.", "Existing administrator preserved."))
    else:
        raise RuntimeError("Unexpected admin-status output")
    origin = cfg["PUBLIC_ORIGIN"]
    if "https" in profiles:
        compose(*up, "--no-deps", "caddy")
    print(t("برنامه روی سرور اجرا شد.", "Application running on server."), engine)
    print(origin + "/watch/")
    print(origin + "/watch/admin")
    port = cfg["APP_PORT"]
    if "https" in profiles:
        print(t("بررسی HTTPS دامنه…", "Checking public HTTPS…"))
        if not health(origin, 10):
            print(t("هنوز دسترسی عمومی تأیید نشد. DNS و پورت‌ها رو بررسی کن.",
                    "Public HTTPS not verified yet. Check DNS and firewall rules."))
            print("docker compose logs --tail=50 caddy")
            return 2
        print(t("دسترسی HTTPS تأیید شد.", "Public HTTPS verified."))
    elif origin.startswith("https:"):
        print(t("وب‌سرور خودت رو برای این مسیر تنظیم کن. نمونه در nginx/watch-location.conf",
                "Route this path through your proxy. See nginx/watch-location.conf"))
        print(f"/watch/  →  http://127.0.0.1:{port}/watch/")
    else:
        print(t("روی کامپیوترت تونل بزن", "Use an SSH tunnel from your computer"))
        print(f"ssh -N -L {port}:127.0.0.1:{port} user@server")
    return 0


def main():
    global FA
    FA = ask("1) فارسی   2) English", "1", lambda x: x in ("1", "2")) == "1"
    if ENV.exists() or ENV.is_symlink():
        cfg = load_config()
        admin = None
        print(t("نصب قبلی پیدا شد. ادامه یا به‌روزرسانی با همین تنظیمات.",
                "Found existing installation. Resume or update with the same settings."))
    else:
        cfg = configure()
        admin = administrator()
    print("\nWatch Together", cfg["PUBLIC_ORIGIN"] + "/watch/", cfg["WATCH_DB"],
          cfg.get("COMPOSE_PROFILES", ""), "\n", ROOT)
    if not confirm(t("نصب با این تنظیمات انجام بشه؟", "Proceed with these settings?")):
        return 1
    if admin is not None:
        save_config(cfg)
    return install(cfg, admin)


if __name__ == "__main__":
    try:
        if not sys.stdin.isatty() or not sys.stdout.isatty():
            raise ValueError("Terminal required")
        import fcntl
        with Path(__file__).open("r") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            sys.exit(main())
    except (KeyboardInterrupt, EOFError):
        print(t("\nنصب متوقف شد.", "\nInstallation cancelled."))
        sys.exit(130)
    except BlockingIOError:
        sys.exit("Another installer is already running.")
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as err:
        if isinstance(err, subprocess.CalledProcessError):
            print(t("اجرای Docker ناموفق بود.", "Docker operation failed."), file=sys.stderr)
        else:
            print(err, file=sys.stderr)
        if ENV.is_file():
            print(t("پس از بررسی خطا، برای ادامه دوباره اجرا کن.", "After fixing the error, resume with"))
            print("sudo bash install.sh")
        sys.exit(1)
