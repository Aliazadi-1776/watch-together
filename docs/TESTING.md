# Tests

Run from the root of a clean checkout. Use Node.js 24, npm, Python 3.8+, FFmpeg with libx264 and FFprobe. These commands do not require a GitHub account or a running public site.

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
npm run smoke
python3 -m unittest qa.test_install qa.test_bootstrap
bash -n install.sh
bash -n deploy/postgres-init.sh
docker compose --profile '*' config --quiet
```

`npm run smoke` starts the built app on loopback with a temporary SQLite file. It checks initial schema setup, bootstrap, authentication, member creation, duplicate handling, disabling, updates, persistence after restart, deletion and logout. The Python unit tests cover the prompts, credentials, busy ports, managed and external database selections, resume, private configuration, failed HTTPS checks and the alternative build. Package selection uses stand-in package managers in a temporary directory.

## End-to-end installer matrix

Run on a disposable Linux Docker host with Buildx, Compose, Python `pexpect`, Bash and Node.js 24. Ensure the current account has Docker access before running these tests. They exercise the interactive installer in a pseudo-terminal, using a unique temporary directory, loopback port and Compose project per run.

```bash
python3 qa/installer.py sqlite
python3 qa/installer.py postgres
python3 qa/installer.py mysql
python3 qa/installer.py mariadb
python3 qa/installer.py sqlite --direct
```

Each test signs in over HTTP and exercises the member and settings API. It then recreates containers, runs the installer again and checks the original credentials, settings and users. Cleanup removes only the generated project, its local application image and its test volumes. Registry images and build cache may remain on the host. `--direct` skips conversion packages. Set `QA_NODE_IMAGE` to use a trusted prebuilt Node 24 Bookworm base with FFmpeg and FFprobe.

On a fresh VPS, separately verify prerequisite installation and public HTTPS using a test domain pointing to that VPS. Check the printed URLs from a second network. A passing loopback test does not check public DNS, certificate issuance, third-party movie availability or the quality of an external network.

## Optional browser check

Install `playwright-core` in a test environment and set `CHROME_PATH` to a Chromium-based browser. After building, run `node qa/pwa.mjs` to check the manifest, offline fallback, install flow and layouts. This test uses a temporary browser profile and a loopback server.

## Two-browser screen sharing

Use the same Playwright and Chrome setup on Linux after building the project. Each run starts a loopback server and creates disposable SQLite accounts. It removes its temporary database and movie fixture when finished.

```bash
node qa/display-pair.mjs stress
node qa/display-pair.mjs movies
node qa/display-pair.mjs native
```

- `stress` sends synthetic video and a test tone, checks voice traffic and reconnects, and exercises the mobile chat keyboard layout, cancellation, video-only sharing and presenter departure.
- `movies` uses FFmpeg to generate an MP4 and checks the playback position after ending a share and switching movies.
- `native` uses Chrome’s tab picker with a generated test page in a disposable browser profile. It checks decoded frames and measures the received audio frequency. This mode requires Chrome with tab capture support.

To exercise TURN explicitly, set `VOICE_TURN_URLS` and `VOICE_TURN_SECRET` for a test relay and use `relay` or `nativeRelay`. Only the latter uses tab capture. The default tests do not require a relay.

For a manual Linux check, play two distinguishable sounds in different applications on one output. Follow the [PipeWire guide](LINUX-AUDIO.fa.md) and check that the viewer hears only the selected app in app mode and both sounds in output mode. Stop the helper while broadcasting and check that sharing ends.
