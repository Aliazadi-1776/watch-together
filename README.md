# Watch Together

**[راهنمای نصب فارسی](README.fa.md)** · [Tests](docs/TESTING.md)

A self-hosted, private watch room with a Persian interface. Watch together, share playback controls, share a screen with audio, talk over voice or text, add subtitles and resume from shared history. Each installation hosts one room. The administrator creates member accounts.

## Install on your Linux server

Extract the entire project into a permanent private directory. In a terminal, open that directory and run

```bash
sudo bash install.sh
```

Use `bash install.sh` if your account already has access to a working Docker installation. Use an interactive SSH terminal. The installer asks for a language, a web serving mode, a port, a database, media conversion and administrator credentials. Review the summary and confirm.

- **New server with a domain** — point DNS at the server first. Allow TCP ports 80 and 443 and reserve UDP 443 for Caddy. Enter only the hostname, such as `watch.example.org`. Caddy handles [automatic HTTPS](https://caddyserver.com/docs/automatic-https).
- **Existing HTTPS reverse proxy** — keep the current web server. Forward `/watch/` unchanged to the selected loopback port, including WebSocket upgrades. For Nginx use [this map](nginx/watch-upgrade.conf) in `http` and [these locations](nginx/watch-location.conf) in the TLS `server` block. Adjust port 3407 if necessary. Overwrite `X-Real-IP` at the proxy. Check `nginx -t` before reloading.
- **No domain** — choose private SSH access. Run the printed SSH tunnel command on your computer with your own server address. Use the exact `http://localhost:PORT/watch/` URL printed by the installer.

The installer starts the database and app, initializes tables, checks HTTP health, verifies login for a newly created administrator and prints both URLs. Save any automatically generated admin password when it appears. Visit `/watch/admin` to create members, then open `/watch/`. Exit status 2 means the app started but the public HTTPS check did not pass. Check DNS, firewall and Caddy logs.

### Database choices

| Engine | New installation | Existing service |
| --- | --- | --- |
| SQLite | Built into Node.js, persisted on the app volume | Uses this installation's file |
| PostgreSQL | Private PostgreSQL 17 container | Default port 5432 |
| MySQL | Private MySQL 8.4 container | Default port 3306 |
| MariaDB | Private MariaDB 11.4 container | Default port 3306 |

Managed servers use persistent volumes and separate generated app and database administrator passwords. No database port is published. Choose an existing service to supply a reachable hostname, port, dedicated database, user and password. Enable verified TLS for network connections. Grant table creation and normal data access in that database, including PostgreSQL schema privileges. Use `host.docker.internal` for the Docker host with a database listener reachable from the Docker network.

### Requirements

The script offers to install missing prerequisites on Debian, Ubuntu and DNF-based Fedora, RHEL, CentOS, Rocky and AlmaLinux. Other distributions need Python 3.8+, Docker Engine, Buildx and `docker compose` supporting `up --wait-timeout`. For package conflicts see Docker's installation guides for [Ubuntu](https://docs.docker.com/engine/install/ubuntu/), [Debian](https://docs.docker.com/engine/install/debian/) or [RHEL](https://docs.docker.com/engine/install/rhel/). The installer does not remove existing container engines.

The build needs access to system repositories, a container registry and npm. The installer checks cached images and tries the official Docker library on Amazon ECR Public if Docker Hub fails. Default media conversion installs FFmpeg and FFprobe from Debian and uses server CPU to produce lower renditions. Choose direct playback for a smaller installation with browser-supported sources. Source availability, media codecs and network conditions affect playback.

For a restricted network, a trusted Node 24 Bookworm image with npm, the standard `node` user, FFmpeg and FFprobe already installed can skip downloading the media packages. Set `WATCH_NODE_IMAGE` at the first launch, for example `sudo env WATCH_NODE_IMAGE=registry.example.org/media/node:24 bash install.sh`. For an existing installation set `NODE_IMAGE` in `.env`. If a build fails while downloading FFmpeg, the installer offers to retry in direct mode and saves that choice only after a successful build. To enable conversion later, set `WATCH_TRANSCODE=1` and rerun the installer.

### Share a screen with audio

On a desktop browser, open the room over HTTPS or localhost. Select **اشتراک صفحه** next to History and choose a tab, an application window or the entire screen. Enable audio in the browser picker if available. Check the preview and audio meter before broadcasting. Everyone in the room, including later arrivals, can watch. System audio can include notifications and the voice call.

Stop sharing from the room or browser to return to the previous online movie, paused at its saved position. If you shared a local file, select it again. Screen shares do not appear in watch history.

If the browser on Linux only provides video, the presenter can use the optional [PipeWire helper](frontend/src/cinema-audio.py). Download it from the preview, play the movie, and run `python3 cinema-audio.py` on the **presenter's desktop** without sudo. Choose the app or output, keep the terminal open, then click **اتصال صدای لینوکس**. If the browser hides device labels, granting microphone access briefly opens the default input to identify the virtual source. Only the selected Cinema input is added to the broadcast. Press Ctrl+C in the terminal to remove the virtual input. See the [Persian guide](docs/LINUX-AUDIO.fa.md).

### Operations

Run commands in the installation directory, using the same account as during installation.

```bash
sudo docker compose ps
sudo docker compose logs --tail=80 watch
sudo docker compose stop
sudo docker compose start
```

- **Resume or upgrade** — retain `.env` and the directory. Copy in updated source files, then run `sudo bash install.sh` again when the room is idle. Existing admins and credentials are preserved. The first admin prompt reappears if setup was interrupted before creation. Keep each installation in a separate directory.
- **Configuration** — let the installer create `.env`. See [.env.example](.env.example) for optional overrides. The file is private, including Base64-encoded external database passwords. Never publish or shell-source it. Use `NODE_IMAGE` or the corresponding database or Caddy image variable to specify a trusted mirror. Changing engines does not migrate data.
- **Backups** — preserve `.env`, the project’s `watch-data` volume and a native backup of any server database. Stop `watch` before copying SQLite files. Accounts and settings live in the selected database. The shared history file `/data/room.json` can contain sensitive URLs. Sessions and active playback are in memory. Restore data under the original project name with compatible database versions. Avoid `docker compose down -v` on an installation you want to keep.
- **Optional services** — catalogs and subtitle search rely on third parties. Direct playback works without a catalog key. Configure `CCLOUD_API_KEY` for the optional provider, or `VOICE_TURN_URLS` and `VOICE_TURN_SECRET` for an existing TURN relay used by voice and screen sharing. These services are not provisioned by this installer. Only share content you have permission to use.
