import base64
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import install as wizard


class WizardTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = self.root / ".env"
        changes = patch.multiple(wizard, ROOT=self.root, ENV=env, FA=False)
        changes.start()
        self.addCleanup(changes.stop)

    def test_direct_fallback_is_saved_only_after_a_successful_build(self):
        cfg = {"WATCH_TRANSCODE":"1", "APP_PORT":"3407"}
        wizard.save_config(cfg)
        before = wizard.ENV.read_bytes()
        failed = subprocess.CalledProcessError(1, ["docker", "compose", "build"])
        with patch.object(wizard, "compose", side_effect=[failed, failed]), patch("builtins.print"), \
                patch.object(wizard, "confirm", return_value=True):
            with self.assertRaises(subprocess.CalledProcessError):
                wizard.build_app(cfg)
        self.assertEqual(wizard.ENV.read_bytes(), before)
        with patch.object(wizard, "compose", side_effect=[failed, None]), patch("builtins.print"), \
                patch.object(wizard, "confirm", return_value=True):
            wizard.build_app(cfg)
        self.assertEqual(cfg["WATCH_TRANSCODE"], "0")
        self.assertEqual(wizard.ENV.read_bytes(), before.replace(b"WATCH_TRANSCODE=1", b"WATCH_TRANSCODE=0"))
        self.assertEqual(wizard.ENV.stat().st_mode & 0o777, 0o600)

    def test_domain_and_input_validation(self):
        self.assertTrue(wizard.domain("play.example.org"))
        for bad in ["localhost", "http://example.org", "example.org/path", "example.org#x",
                    "example.org\nDB_HOST=bad", "one-.example.org", "127.0.0.1", "a..b"]:
            self.assertFalse(wizard.domain(bad))
        for bad in ("127.0.0.1", "::1", "localhost", "0.0.0.0", "db:3306"):
            self.assertFalse(wizard.db_host(bad))
        for good in ("db", "host.docker.internal", "10.0.0.1", "2001:db8::1"):
            self.assertTrue(wizard.db_host(good))
        self.assertFalse(wizard.port_number("100000"))
        self.assertFalse(wizard.port_number("2e3"))

    @patch("builtins.print")
    def test_managed_engines(self, _):
        for i, engine in enumerate(wizard.ENGINES, 1):
            with patch("builtins.input", side_effect=["1", "play.example.org", "", str(i), "1", "y"]
                       if i > 1 else ["1", "play.example.org", "", "1", "y"]), patch.object(wizard, "available", return_value=True):
                cfg = wizard.configure()
            self.assertEqual(cfg["PUBLIC_ORIGIN"], "https://play.example.org")
            self.assertEqual(cfg["WATCH_DB"], engine)
            if i == 1:
                self.assertEqual(cfg["COMPOSE_PROFILES"], "https")
                self.assertNotIn("DB_PASSWORD", cfg)
            else:
                self.assertEqual(cfg["COMPOSE_PROFILES"], "https," + engine)
                self.assertEqual(cfg["DB_HOST"], engine)
                self.assertNotEqual(cfg["DB_PASSWORD"], cfg["DB_ROOT_PASSWORD"])
                self.assertGreaterEqual(len(cfg["DB_PASSWORD"]), 40)

    @patch("builtins.print")
    def test_external_databases(self, _):
        raw = "$hello #رمز '\" \\"
        for i, engine in enumerate(wizard.ENGINES[1:], 2):
            answers = ["2", "play.example.org", "8033", str(i), "2", "host.docker.internal",
                       "", "watch_db", "watch_user", "", "n"]
            with patch("builtins.input", side_effect=answers), patch.object(wizard, "available", return_value=True), \
                    patch("getpass.getpass", return_value=raw):
                cfg = wizard.configure()
            self.assertEqual(cfg["WATCH_DB"], engine)
            self.assertNotIn("COMPOSE_PROFILES", cfg)
            self.assertNotIn("DB_ROOT_PASSWORD", cfg)
            self.assertEqual(cfg["DB_TLS"], "1")
            self.assertEqual(cfg["WATCH_TRANSCODE"], "0")
            self.assertEqual(base64.b64decode(cfg["DB_PASSWORD_B64"]).decode(), raw)

    def test_busy_port_reprompt_and_saved_config(self):
        with patch("builtins.print"), patch("builtins.input", side_effect=["1", "3", "3407", "3408", "1", ""]), \
                patch.object(wizard, "available", side_effect=lambda p, *args:p not in (80, 3407)):
            cfg = wizard.configure()
        self.assertEqual(cfg["PUBLIC_ORIGIN"], "http://localhost:3408")
        wizard.save_config(cfg)
        self.assertEqual(wizard.load_config(), cfg)
        self.assertEqual(wizard.ENV.stat().st_mode & 0o777, 0o600)
        with self.assertRaises(FileExistsError):
            wizard.save_config({"APP_PORT":"1234"})
        self.assertEqual(wizard.load_config(), cfg)

    def test_unmanaged_config_untouched(self):
        wizard.ENV.write_text("OTHER_PROJECT=1\n")
        with self.assertRaises(ValueError):
            wizard.load_config()
        self.assertEqual(wizard.ENV.read_text(), "OTHER_PROJECT=1\n")

    @patch("builtins.print")
    def test_resume_uses_no_password_and_does_not_replace_admin(self, _):
        cfg = {"PUBLIC_ORIGIN":"http://localhost:3407", "APP_PORT":"3407", "WATCH_DB":"sqlite"}
        with patch.object(wizard, "images"), patch.object(wizard, "compose"), \
                patch.object(wizard, "health", return_value=True), patch.object(wizard, "cli", return_value="present") as cli:
            self.assertEqual(wizard.install(cfg), 0)
            cli.assert_called_once_with("admin-status")

    @patch("builtins.print")
    def test_public_failure_is_not_reported_as_success(self, _):
        cfg = {"PUBLIC_ORIGIN":"https://play.example.org", "APP_PORT":"3407",
               "WATCH_DB":"sqlite", "COMPOSE_PROFILES":"https"}
        with patch.object(wizard, "images"), patch.object(wizard, "compose"), \
                patch.object(wizard, "health", side_effect=[True, False]), patch.object(wizard, "cli", return_value="present"):
            self.assertEqual(wizard.install(cfg), 2)

    @patch("builtins.print")
    def test_generated_admin(self, _):
        with patch("builtins.input", side_effect=["admin", "مدیر"]), patch("getpass.getpass", return_value=""):
            user, name, password, generated = wizard.administrator()
        self.assertTrue(generated)
        self.assertEqual((user, name), ("admin","مدیر"))
        self.assertGreaterEqual(len(password), 20)


if __name__ == "__main__":
    unittest.main()
