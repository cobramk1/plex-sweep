<p align="center">
  <img src="assets/icon.png" alt="PlexSweep Icon" width="128" height="128" />
</p>

<h1 align="center">PlexSweep</h1>

<p align="center">
  <strong>Seerr-inspired Dockerized Plex library manager for detecting duplicate movies &amp; TV shows, checking unplayable media, and safely bulk-deleting files.</strong>
</p>

<p align="center">
  <a href="https://github.com/cobramk1/plex-sweep/actions/workflows/docker-publish.yml">
    <img src="https://github.com/cobramk1/plex-sweep/actions/workflows/docker-publish.yml/badge.svg" alt="Build and Publish Docker Image" />
  </a>
  <a href="https://github.com/cobramk1/plex-sweep/pkgs/container/plex-sweep">
    <img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fcobramk1%2Fplex--sweep-4f46e5?logo=docker&logoColor=white" alt="GHCR Image" />
  </a>
</p>

## Features

- **Duplicate Detection**
  - **Movies**: Detects both merged **multi-version** files (e.g. 4K + 1080p under one entry) and **split/unmerged** duplicate entries (same TMDB/IMDB/TVDB ID or matching title & year, including across separate libraries).
  - **TV Shows & Episodes**: Detects split duplicate TV show entries as well as duplicate episode files across seasons.
  - **Smart Auto-Select Rules**: One-click selection for *Keep Best Quality*, *Keep Largest*, *Keep Smallest*, or *Keep Newest* — always preserving at least one copy per group.
- **Multi-Select Bulk Delete**
  - Seerr-style **2:3 poster grid** and **detailed table view** for both Movies and TV Shows.
  - Filter by library, resolution, watched status, genre, or duplicates-only, and sort by title, year, size, date added, or rating.
  - Checkboxes, **Select Mode**, **Select Page**, and **Shift+Click** range selection.
  - TV show detail modal lets you delete an entire show, individual episodes, or specific duplicate episode files.
  - Floating bottom bulk action bar + confirmation modal with full file paths, total space to reclaim, all-copies warning, and live deletion summary.
- **Safety & Auditability**
  - **Dry Run Mode** simulates deletions and logs what would be removed without touching Plex files.
  - Persistent **Activity Log** tracking deleted items, reclaimed space, and any Plex API errors.
  - **Demo Mode** built in so you can test every feature immediately without connecting a live Plex server.
  - Plex token is stored server-side in `/app/config/settings.json` (mode `0600`) and masked in API responses.

### 1. Deploy in Portainer

#### Option A: Stacks → Repository (builds directly on your server)
1. In **Portainer**, open **Stacks** → **+ Add stack**.
2. Choose **Repository**.
3. Set **Name** to `plexsweep`, **Repository URL** to `https://github.com/cobramk1/plex-sweep.git`, **Reference** to `refs/heads/main`, and **Compose path** to `docker-compose.yml`.
4. (Optional) Enable **Authentication** with a GitHub personal access token if your repo is private.
5. Click **Deploy the stack**.

#### Option B: Stacks → Web editor (uses the pre-built GHCR image)
1. In **Portainer**, open **Stacks** → **+ Add stack**.
2. Choose **Web editor**, name it `plexsweep`, and paste:

```yaml
services:
  plexsweep:
    image: ghcr.io/cobramk1/plex-sweep:latest
    container_name: plexsweep
    ports:
      - "5056:5056"
    volumes:
      - plexsweep_config:/app/config
    environment:
      - TZ=UTC
      - PORT=5056
    restart: unless-stopped

volumes:
  plexsweep_config:
```

3. If the repository is **private**, either make the GHCR package public under GitHub **Packages → Package settings**, or add `ghcr.io` credentials under Portainer **Registries** using a GitHub Personal Access Token with `read:packages`.
4. Click **Deploy the stack**, then open `http://<your-server-ip>:5056`.

## Drive Capacity & `% Free` Space (Optional Read-Only Mounts)

Plex's API only reports media file sizes — it does not expose hard drive total size or free space. Mounting a single **read-only (`:ro`) parent folder** automatically detects **all current and future drives** with zero per-drive setup.

In **Portainer → Stacks → Repository**, set **Compose path** to the file matching your server:

| Platform | Compose path | Read-only mount |
| --- | --- | --- |
| **OpenMediaVault / Debian / Ubuntu** | `docker-compose.omv.yml` | `/srv:/srv:ro` |
| **Unraid** | `docker-compose.unraid.yml` | `/mnt:/mnt:ro` |
| **Synology / QNAP** | `docker-compose.synology.yml` | `/volume1:/volume1:ro` |
| **Universal Linux (any path)** | `docker-compose.linux-auto.yml` | `/:/host:ro` + `HOST_FS_PREFIX=/host` |

> The default `docker-compose.yml` intentionally omits host mounts so it stays safe on macOS/Windows Docker Desktop.

## Quick Start (Docker Compose)

```bash
git clone <your-repo-url> plex-sweep
cd plex-sweep
docker compose up -d --build
```

Open **http://localhost:5056** in your browser (port `5056` is used by default so it runs cleanly alongside Seerr on `5055`).

> **Note:** On first launch you can:
> 1. **Sign in with Plex** (OAuth PIN flow) and pick your server,
> 2. **Connect Manually** with your Plex Server URL and `X-Plex-Token`, or
> 3. **Launch Demo Library** to preview everything with realistic sample movies and TV shows.

## Plex Requirement: Enable Media Deletion

For PlexSweep to delete files from disk, enable media deletion inside Plex:

1. Open **Plex Web** → **Settings** → **Library**.
2. Check **Allow media deletion**.
3. Save changes.

Without this setting, Plex returns `403 Forbidden` on delete requests (which PlexSweep clearly reports in the summary modal).

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `5056` | HTTP port for the web UI and API |
| `CONFIG_DIR` | `/app/config` (`./config` locally) | Directory for persistent `settings.json` and `audit.json` |
| `TZ` | `UTC` | Container timezone |
| `PLEX_URL` | — | Optional initial Plex server URL (used on first boot only) |
| `PLEX_TOKEN` | — | Optional initial `X-Plex-Token` (used on first boot only) |
| `PLEX_TIMEOUT_MS` | `30000` | Optional Plex request timeout in milliseconds (scan requests scale up to `120000`) |
| `HOST_FS_PREFIX` | — | Optional host root mount prefix for auto-probing drive capacity (e.g. `/host` with `- /:/host:ro`; `/host` is also auto-checked) |
| `DRIVE_LABELS` | — | Optional comma-separated custom drive labels (`path=Label,path2=Label2`) |
| `DEMO_MODE` | `false` | Optional `true` to start in Demo Mode on first boot |

## Local Development

```bash
npm install
npm run dev      # Starts API server (:5056) + Vite dev server (:5173)
npm run typecheck
npm test
npm run build
npm start        # Serves production build from dist/ on :5056
```

## Finding Your `X-Plex-Token`

If you prefer manual setup over the built-in Plex OAuth sign-in:
1. Open any movie or episode in Plex Web.
2. Click `...` → **Get Info** → **View XML**.
3. Copy the value of `X-Plex-Token=...` from the URL query string.
