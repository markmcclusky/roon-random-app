# Running Roon Random Album in Docker

The web version runs as a small server on your network. Open it in any
browser (phone, tablet, laptop) on the same network. The image works on
Intel and ARM machines (Apple Silicon Macs, Raspberry Pi 4/5, most NAS
devices).

## Quick start

You need your Roon Core's IP address: in Roon, open **Settings → About**,
or look it up in your router.

```bash
docker run -d \
  --name roon-random-album \
  --restart unless-stopped \
  -p 3000:3000 \
  -e ROON_HOST=192.168.1.10 \
  -v roon-random-data:/data \
  ghcr.io/markmcclusky/roon-random-app:latest
```

Or with Docker Compose: download [`docker-compose.yml`](docker-compose.yml),
change `ROON_HOST`, and run `docker compose up -d`.

Then:

1. In Roon, open **Settings → Extensions** and enable
   **Roon Random Album (Web)**. You only do this once; the pairing is kept
   in the data volume.
2. Open `http://<ip-of-the-machine-running-docker>:3000` on any device.

On iPhone, use Safari's **Share → Add to Home Screen** to get a full-screen
app icon.

## Settings

| Variable    | Default | Description                                                                     |
| ----------- | ------- | ------------------------------------------------------------------------------- |
| `ROON_HOST` | (none)  | Roon Core IP address. Without it, the server tries auto-discovery (Linux only). |
| `ROON_PORT` | `9330`  | Roon Core extension port. Rarely needs changing.                                |
| `PORT`      | `3000`  | Port the web server listens on inside the container.                            |

To use a different port on your machine, change the left side of the port
mapping, for example `-p 8080:3000`.

Data (settings, activity history and the Roon pairing token) lives in
`/data`. Keep that volume, or you'll need to enable the extension in Roon
again.

## Docker Desktop on Mac

- **Set `ROON_HOST`.** Docker Desktop runs containers in a virtual machine,
  so Roon's auto-discovery broadcasts never reach them.
- **Allow Local Network access.** On macOS 15 and later, Docker Desktop
  needs permission to reach devices on your network: **System Settings →
  Privacy & Security → Local Network → Docker**. Without it, the server
  can't connect to your Core (the log shows `EHOSTUNREACH`).
- **Start on login.** For the app to be available after a restart, turn on
  **Start Docker Desktop when you sign in** in Docker Desktop's settings.
  `--restart unless-stopped` then brings the container back.

## Linux: auto-discovery

On Linux you can skip `ROON_HOST` and let the server find your Core, as long
as the container shares the host's network:

```bash
docker run -d --name roon-random-album --restart unless-stopped \
  --network host -v roon-random-data:/data \
  ghcr.io/markmcclusky/roon-random-app:latest
```

With host networking there's no port mapping; the app is on port 3000
(change with `-e PORT=8080`).

## Building the image yourself

```bash
git clone https://github.com/markmcclusky/roon-random-app.git
cd roon-random-app
docker build -t roon-random-album .
```

## Troubleshooting

- **Check the server:** `docker logs roon-random-album` shows the
  connection to your Core. `http://<host>:3000/api/health` returns
  `"paired": true` once the extension is enabled in Roon.
- **Extension doesn't appear in Roon:** the server can't reach the Core.
  Check `ROON_HOST`, that both machines are on the same network, and (on a
  Mac) Docker's Local Network permission.
- **Security:** the app has no login. Anyone who can reach the port can
  control playback, so keep it on your home network and don't forward the
  port on your router.

## Running without Docker

With Node.js 20 or later:

```bash
npm install
ROON_HOST=192.168.1.10 npm run web
```

Data is stored in `./data` (change with `DATA_DIR`).
