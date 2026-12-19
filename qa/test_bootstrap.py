"""Exercise package selection with a private PATH and no real package manager."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class PrerequisiteTests(unittest.TestCase):
    def plan(self, distro, existing=False):
        source = (Path(__file__).resolve().parents[1] / "install.sh").read_text()
        functions = source[source.index("have_python()"):source.index("if ! have_tools; then")]
        with tempfile.TemporaryDirectory() as working:
            root = Path(working)
            for name in ("etc/apt/sources.list.d", "etc/apt/keyrings", "etc/yum.repos.d"):
                (root / name).mkdir(parents=True, exist_ok=True)
            (root / "etc/os-release").write_text(f"ID={distro}\nVERSION_CODENAME=test\n")
            for tool in ("grep", "chmod", "install"):
                (root / tool).symlink_to(shutil.which(tool))
            dummy = {"apt-get":'echo apt-get "$@"', "dnf":'echo dnf "$@"', "dpkg":"echo amd64",
                     "dpkg-query": "echo installed" if existing else "exit 1",
                     "curl":'echo curl "$@"\nfor arg in "$@"; do last=$arg; done\n: > "$last"'}
            if existing:
                dummy.update({"docker": "exit 1", "dockerd": "exit 0"})
            for name, body in dummy.items():
                target = root / name
                target.write_text("#!/bin/sh\n" + body + "\n")
                target.chmod(0o700)
            test = "set -euo pipefail\n" + functions.replace("/etc/", "./etc/") + "\ninstall_packages"
            return subprocess.check_output(["/bin/bash", "-c", test], text=True, cwd=root, env={"PATH":working})

    def test_new_engine(self):
        for distro in ("debian", "ubuntu", "fedora", "centos", "rhel", "rocky", "almalinux"):
            with self.subTest(distro=distro):
                plan = self.plan(distro)
                for pkg in ("python3", "docker-ce-cli", "containerd.io", "docker-buildx-plugin", "docker-compose-plugin"):
                    self.assertIn(pkg, plan)
                self.assertIn("https://download.docker.com/linux/", plan)

    def test_existing_distro_engine(self):
        for distro in ("ubuntu", "debian"):
            plan = self.plan(distro, existing=True)
            self.assertNotIn("docker-ce-cli", plan)
            self.assertIn("docker-compose", plan)
            self.assertIn("docker-buildx", plan)
            self.assertIn("--no-remove", plan)


if __name__ == "__main__":
    unittest.main()
