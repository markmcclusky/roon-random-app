# Roon Random Album

An app for discovering music through intelligent random album selection from your Roon library. It connects to your Roon Core to provide weighted genre filtering, artist exploration, and smart session tracking.

It comes in two versions built from the same code:

- **Desktop app** for macOS and Windows (Electron).
- **Web app** that runs as a server on your network, in Docker or with Node.js, and works in any browser: phones, tablets and computers.

Both have the same features and can be used side by side.

## Table of Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Installation](#installation)
  - [Which version?](#which-version)
  - [Desktop app](#desktop-app)
  - [Web app with Docker](#web-app-with-docker)
  - [Web app with Node.js](#web-app-with-nodejs)
  - [Build from source](#build-from-source)
- [Setup](#setup)
- [Usage](#usage)
- [Architecture](#architecture)
- [Configuration](#configuration)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Technical Notes](#technical-notes)
- [Contributing](#contributing)
- [Support](#support)

## Features

### 🎲 Smart Random Album Selection

- **Weighted Genre Selection**: Genres with more albums have proportionally higher chances of being selected
- **Hierarchical Genre Filtering**: Expandable genres reveal subgenres for more precise music discovery
- **Session Tracking**: Avoids repeating albums within the same session until all options are exhausted
- **Multi-Genre Support**: Select multiple genres and subgenres for varied listening experiences

### 🎯 Artist Exclusion Filtering

- **Exclude Specific Artists**: Prevent albums from selected artists from appearing in random selection
- **Settings Modal**: Clean filter icon button opens settings for managing exclusions
- **Add/Remove Artists**: Simple interface to add artists by name or remove them individually
- **Clear All**: Quickly remove all exclusions with confirmation
- **Persistent Storage**: Exclusions persist across app restarts
- **Smart Matching**: Case-insensitive matching handles collaborations ("Artist1 / Artist2")
- **Helpful Feedback**: Clear error message when all available albums are from excluded artists

### 🌐 Manual Connection

> **New in v1.7.0**: Connect to Roon Core via IP address

- **Auto-discovery or Manual**: Choose between automatic network discovery or manual IP configuration
- **Reliable Connection**: Ideal for complex networks, VPNs, or when auto-discovery fails
- **Connection Testing**: Test connectivity before saving settings
- **Easy Access**: Gmail-style dropdown in toolbar for quick connection mode switching

### 🎵 Now Playing Integration

- **Real-time Display**: Shows current track, album, artist, cover art, and track progress
- **Interactive Progress Bar**: Click anywhere on the progress bar to seek to that position in the track
- **Transport Controls**: Play, pause, next, previous with keyboard shortcuts
- **Volume Control**: Integrated volume slider for supported zones with mute function
- **Manual Refresh**: Refresh now-playing status to sync with latest Roon state
- **Blurred Background**: Subtle blurred album art backdrop enhances visual appeal

### 📚 Profile/Library Switching

- **Multiple Library Support**: Switch between different Roon profiles if your setup has multiple music libraries
- **Quick Switching**: Select different profiles from the toolbar to access separate collections
- **Seamless Transition**: Profile changes update available zones and content automatically
- **Automatic Detection**: Profiles appear only when your Roon setup has multiple libraries configured

**Note**: This feature is only available for Roon installations with multiple profiles configured in Roon Settings.

### 🎨 Artist Discovery

- **More from Artist**: Intelligent exploration of an artist's discography
- **Smart Cycling**: Plays through all other albums by an artist before repeating
- **Session Memory**: Remembers what you've heard to ensure variety

### 📱 Modern Interface

- **Clean Design**: Adaptive light/dark theme based on system preferences
- **Activity Feed**: Visual history of recently played albums from the app with replay functionality, persists across sessions
- **Responsive Layout**: Three columns on desktop, two on tablets and narrow windows, and a tabbed layout on phones (Now Playing, Genres, Activity) with a Play Random Album button always in reach
- **Touch Friendly**: Larger controls, progress bar and volume slider on touch screens

### 🌐 Web App

> **New in v2.0.0**

- **Any Device**: Use the app from any browser on your network, including phones and tablets
- **Per-Device Zones**: Each device remembers its own zone, so your phone can control the kitchen while your laptop controls the office
- **Home Screen App**: Add it to your iPhone or Android home screen for a full-screen app icon
- **Docker Image**: One container for Intel and ARM machines (Apple Silicon Macs, Raspberry Pi, most NAS devices)
- **Live Updates**: Now Playing and track progress update instantly on every connected device

### ⌨️ Keyboard Shortcuts

**Playback Controls:**

- `Space` - Play/Pause current track
- `→` - Next track
- `←` - Previous track

**Album Discovery:**

- `R` - Play random album (respects genre filters and artist exclusions)
- `A` - More from current artist (intelligent cycling through discography)

**Note**: Keyboard shortcuts work when the app window (or browser tab) is focused.

## Screenshots

### Main Interface

![Main Interface](screenshots/mainscreenshot.png)

_The app features a clean three-column layout with adaptive light/dark theme based on system preferences._

**Layout:**

- **Left Column**: Now Playing with album art, transport controls, and volume slider
- **Center Column**: Genre filter with toggleable selection, expandable subgenres (for genres with 50+ albums), and album counts
- **Right Column**: Activity feed showing recently played albums with replay functionality

**Additional Views:**

- Settings modal for artist exclusion management

![Artist Exclusion](screenshots/artistexclude.png)

- Manual connection configuration dialog

![Manual Connection](screenshots/manualconfig.png)

![Connection Settings](screenshots/connectionsettings.png)

## Installation

### Which version?

|                    | Desktop app            | Web app                                                 |
| ------------------ | ---------------------- | ------------------------------------------------------- |
| **Runs on**        | Your Mac or Windows PC | A computer, NAS or Raspberry Pi that's always on        |
| **Use it from**    | That computer          | Any browser on your network: phones, tablets, computers |
| **Install**        | Download and open      | Docker (recommended) or Node.js                         |
| **Roon extension** | Roon Random Album      | Roon Random Album (Web)                                 |

### Requirements

- **Roon**: Active Roon subscription and a Roon Core running on your network
- **Desktop app**: macOS 12.0 (Monterey) or later, or Windows 10 (64-bit) or later
- **Web app**: Docker, or Node.js 20 or later; any modern browser to use it

### Desktop App

#### macOS

1. Download the appropriate `.dmg` file from the [Releases](https://github.com/markmcclusky/roon-random-app/releases) page:
   - **Apple Silicon (M1/M2/M3/M4)**: Download the `-arm64.dmg` file
   - **Intel Macs**: Download the `-x64.dmg` file
2. Open the DMG and drag the app to your Applications folder
3. Launch "Roon Random Album" from Applications

The macOS app is signed and notarized, and should launch without issues. If launch is blocked, go to System Settings > Privacy & Security, where you should see a message about the blocked app with an "Open Anyway" button.

If you get an error message stating that the app is damaged and can't be opened, it's been blocked by Gatekeeper. Go to the terminal and run: `xattr -dr com.apple.quarantine /path/to/Roon\ Random\ Album.app` which should clear the error and allow you to launch.

#### Windows

1. Download the `.msi` file from the [Releases](https://github.com/markmcclusky/roon-random-app/releases) page
   - File name format: `Roon-Random-Album-x.x.x.msi` (e.g., `Roon-Random-Album-1.8.0.msi`)
2. Double-click the MSI file to launch the installer wizard
   - **Note**: Windows SmartScreen may show a warning. The app is built and packaged automatically but does not include an EV code signing certificate. This is normal for open-source Electron apps.
   - Click "More info" then "Run anyway" to proceed with installation
3. Follow the installation wizard:
   - Choose installation location (default: `C:\Program Files\RoonRandomAlbum\`)
   - Installation creates a Start Menu entry and optional desktop shortcut
4. Launch from the Start Menu (search for "Roon Random Album")

**Uninstallation**: Use Windows Settings > Apps > Installed apps, or Control Panel > Programs > Uninstall a program

**Alternative**: Download the Windows ZIP file for a portable installation without an installer.

### Web App with Docker

The image is published at `ghcr.io/markmcclusky/roon-random-app` and runs on Intel and ARM machines.

**1. Find your Roon Core's IP address.** In Roon, open **Settings > About**, or look it up in your router.

**2. Start the container.** Either with `docker run`:

```bash
docker run -d \
  --name roon-random-album \
  --restart unless-stopped \
  -p 3000:3000 \
  -e ROON_HOST=192.168.1.10 \
  -v roon-random-data:/data \
  ghcr.io/markmcclusky/roon-random-app:latest
```

Or with Docker Compose: download [`docker-compose.yml`](docker-compose.yml), set `ROON_HOST` to your Core's address, and run:

```bash
docker compose up -d
```

**3. Enable the extension.** In Roon, open **Settings > Extensions** and enable **Roon Random Album (Web)**. You only do this once; the pairing is saved in the data volume.

**4. Open the app** at `http://<ip-of-the-docker-machine>:3000` on any device on your network. On iPhone, use Safari's **Share > Add to Home Screen** for a full-screen app icon.

#### Docker settings

| Variable    | Default | Description                                                                    |
| ----------- | ------- | ------------------------------------------------------------------------------ |
| `ROON_HOST` | (none)  | Roon Core IP address. Without it, the server uses auto-discovery (Linux only). |
| `ROON_PORT` | `9330`  | Roon Core extension port. Rarely needs changing.                               |
| `PORT`      | `3000`  | Port the web server listens on inside the container.                           |

- **Different port:** change the left side of the port mapping, for example `-p 8080:3000`.
- **Data:** settings, activity history and the Roon pairing are kept in `/data`. Keep the volume, or you'll need to enable the extension in Roon again.
- **Updating:** `docker pull ghcr.io/markmcclusky/roon-random-app:latest`, then recreate the container (`docker compose up -d` with Compose). Your data volume is kept.

#### Docker Desktop on Mac and Windows

- **Set `ROON_HOST`.** Docker Desktop runs containers in a virtual machine, so Roon's auto-discovery can't reach them.
- **Mac: allow Local Network access.** On macOS 15 and later, Docker Desktop needs permission to reach devices on your network: **System Settings > Privacy & Security > Local Network > Docker**. Without it, the app can't reach your Core.
- **Start on login.** Turn on **Start Docker Desktop when you sign in** so the app comes back after a restart.

#### Linux: auto-discovery

On Linux you can leave out `ROON_HOST` and let the app find your Core, if the container uses the host's network:

```bash
docker run -d --name roon-random-album --restart unless-stopped \
  --network host -v roon-random-data:/data \
  ghcr.io/markmcclusky/roon-random-app:latest
```

There's no port mapping with host networking; the app is on port 3000 (change it with `-e PORT=8080`).

See [DOCKER.md](DOCKER.md) for building the image yourself and more troubleshooting.

### Web App with Node.js

To run the web app without Docker, with Node.js 20 or later:

```bash
git clone https://github.com/markmcclusky/roon-random-app.git
cd roon-random-app
npm install
ROON_HOST=192.168.1.10 npm run web
```

Then enable **Roon Random Album (Web)** in Roon and open `http://<this-computer's-ip>:3000`. The server prints its addresses when it starts. Data is stored in `./data` (change it with `DATA_DIR`). Leave out `ROON_HOST` to use auto-discovery.

### Build from Source

```bash
# Clone the repository
git clone https://github.com/markmcclusky/roon-random-app.git
cd roon-random-app

# Install dependencies
npm install

# Desktop app in development mode
npm run dev

# Web app in development mode
npm run web:dev

# Build desktop installers
npm run make

# Build the Docker image
docker build -t roon-random-album .
```

## Setup

### First Launch

1. Start the app (desktop), or start the server and open it in a browser (web)
2. Ensure your Roon Core is running on the same network
3. The app will automatically discover (or, with `ROON_HOST`, connect to) your Roon Core
4. Authorize the connection in Roon (Settings > Extensions): **Roon Random Album** for the desktop app, **Roon Random Album (Web)** for the web app
5. Select your preferred output zone from the dropdown

**Web app zones:** each device remembers its own zone. A device that hasn't chosen one starts with the zone chosen most recently on any device.

### Pairing with Roon

The app uses Roon's official API and requires authorization:

- Connection tokens are automatically managed and persisted
- Pairing status is displayed in the top toolbar
- No manual configuration required for auto-discovery

### Manual Connection

If auto-discovery doesn't work (VPN, complex network, firewall), use manual connection:

1. Click the **Roon Server** dropdown in the toolbar
2. Select **Manual connection**
3. Click **Connection settings...** at the bottom of the dropdown
4. Enter your Roon Core's IP address (find it in Roon Settings > About)
5. Enter the port (default is 9330)
6. Click **Test Connection** to verify
7. Click **Save & Reconnect**

The app will remember your settings. Switch back to auto-discovery anytime via the dropdown.

**Web app:** set the Core's address with the `ROON_HOST` environment variable instead. It's applied every time the server starts, so it takes priority over changes made in the dropdown.

## Usage

### Basic Operation

1. **Select Genres** (optional): Click genres in the center panel to select/deselect them for filtering
2. **Choose Output Zone**: Select your desired audio output from the toolbar dropdown
3. **Play Random Album**: Click the dice button or press `R` to start playback

### On Phones

The phone layout shows one panel at a time. Use the tabs at the bottom to switch between **Now Playing**, **Genres** and **Activity**. The **Play Random Album** button sits above the tabs on every panel, and the Genres tab shows how many genres you've selected. Starting an album switches to Now Playing.

### Genre Filtering

- **How to Select**: Click on genre names to select/deselect them (selected genres are highlighted)
- **No Selection**: Chooses from your entire album library
- **Single Genre**: Plays only albums from that genre
- **Multiple Genres**: Uses weighted selection based on album counts per genre
- **Expandable Genres**: Genres with 50+ albums show a triangle icon - click the triangle to reveal subgenres
- **Subgenre Selection**: Click on subgenre names to individually select them for targeted discovery
- **Album Counts**: Numbers show how many albums each genre and subgenre contains
- **Mixed Selection**: Combine parent genres and specific subgenres for nuanced filtering
- **Clear All**: Use the "Clear Selections" button to deselect all genres at once

### Artist Exclusion

**Managing Artist Exclusions:**

1. Click the **filter icon** button in the toolbar (next to "Play Random Album")
2. Enter an artist name in the text field
3. Click **Add** to exclude that artist from random selection
4. Use **Remove** to delete individual exclusions
5. Click **Clear All** to remove all exclusions at once

**How It Works:**

- Albums from excluded artists will be automatically skipped during random selection
- Works with genre filtering - both filters apply together
- Case-insensitive matching (e.g., "beatles" matches "The Beatles")
- Handles collaborations by matching the primary artist name
- If all available albums are from excluded artists, you'll see a helpful error message

### Artist Exploration

- Click on artist name in Now Playing to explore the current artist's discography
- Smart session tracking ensures you hear different albums before repeats
- Automatically cycles through the artist's entire catalog

### Activity Feed

- Visual history of recently played albums
- Click any album to replay it instantly
- Timestamps show when each album was played
- Feed persists across sessions

### Profile Switching

**If you have multiple Roon profiles configured:**

1. Click the **Profile** dropdown in the toolbar
2. Select a different profile to switch music libraries
3. Available zones and content will update automatically

**Note**: This option only appears when your Roon setup has multiple profiles configured. Most users have a single profile and won't see this option.

## Architecture

### Technology Stack

- **Frontend**: React 18 with vanilla JavaScript (no JSX compilation, no build step); React is bundled with the app
- **Desktop Backend**: Electron main process with Node.js
- **Web Backend**: Node.js HTTP server with a WebSocket for live updates
- **Roon Integration**: Official Roon Labs API packages
- **Storage**: electron-store (desktop) and conf (web) for persistent settings
- **Styling**: CSS custom properties with system theme adaptation and responsive layouts

Both versions share the same Roon service, request handlers and user interface. Only the way the interface talks to the backend differs: Electron IPC in the desktop app, HTTP and WebSocket in the web app.

### Project Structure

```
├── roonService.js         # Core Roon API integration (shared)
├── handlers.js            # Request handlers with validation (shared)
├── storeDefaults.js       # Default settings (shared)
├── main.js                # Desktop: Electron main process entry point
├── ipcHandlers.js         # Desktop: registers handlers over Electron IPC
├── preload.cjs            # Desktop: secure renderer-main bridge
├── server/
│   ├── index.js           # Web: server entry point and settings
│   └── app.js             # Web: HTTP API, WebSocket, images, static files
├── renderer/
│   ├── index.html         # UI template and styles
│   ├── index.js           # React application logic
│   ├── webBridge.js       # Web: browser version of the preload bridge
│   ├── components/        # React components
│   └── vendor/            # Bundled React
├── Dockerfile             # Web app image
├── docker-compose.yml     # Example Docker Compose setup
├── assets/                # Application icons and resources
└── forge.config.cjs       # Electron Forge build configuration
```

### Key Components

- **Roon Service**: Handles all music library operations and playback
- **Handler Layer**: Validated requests from the UI, served over Electron IPC or HTTP
- **Session Management**: Tracks played albums and preferences
- **Genre Engine**: Weighted random selection with caching
- **Transport Integration**: Real-time playback control and status

## Configuration

### Persistent Settings

The app automatically saves:

- Roon Core pairing tokens
- Last selected output zone
- Genre filter preferences
- Excluded artists
- Activity feed
- Connection settings

### Data Storage

- **macOS**: `~/Library/Application Support/Roon Random Album/`
- **Windows**: `%LOCALAPPDATA%\RoonRandomAlbum\`
- **Web app (Docker)**: the `/data` volume
- **Web app (Node.js)**: `./data` in the project folder, or the `DATA_DIR` folder
- **Config File**: `config.json` contains all persistent state

The web app's zone choice is saved in each browser, not on the server.

## Development

### Prerequisites

```bash
node --version  # Should be 16.0.0 or higher
npm --version   # Should be 8.0.0 or higher
```

### Technical Requirements

- **Node.js**: 16.0.0 or higher for the desktop app; 20 or higher for the web app (20.x or 22.x recommended for development)
- **npm**: 8.0.0 or higher
- **Electron**: 30.x (automatically installed with dependencies)
- **Roon Core**: Active Roon subscription and Roon Core running on your network

### Available Scripts

- `npm start` - Run the desktop app in production mode
- `npm run dev` - Run the desktop app with development debugging enabled
- `npm run web` - Run the web app server
- `npm run web:dev` - Run the web app server with debug logging
- `npm run vendor` - Refresh the bundled React files after upgrading React
- `npm run make` - Build distributable packages
- `npm run package` - Package without creating installers
- `npm test` - Run tests in watch mode
- `npm run test:run` - Run tests once (CI mode)
- `npm run test:ui` - Run tests with Vitest UI (interactive mode)
- `npm run lint` - Check for linting issues
- `npm run lint:fix` - Auto-fix linting issues
- `npm run format` - Format code with Prettier
- `npm run format:check` - Check code formatting without making changes

### Building Distribution

```bash
npm run make                          # desktop installers
docker build -t roon-random-album .   # web app image
```

Pushing a version tag (e.g. `v2.0.0`) runs GitHub Actions that build the signed desktop apps for a release and publish the multi-architecture Docker image to `ghcr.io`.

The desktop build creates:

**macOS:**

- DMG installer (both ARM64 and Intel x64)
- ZIP archive for manual installation

**Windows:**

- MSI installer (WiX-based, standard Windows Installer format)
- ZIP archive for portable installation

Output in `out/` directory

### Code Style

- ES6 modules throughout
- Functional React components with hooks
- Comprehensive error handling
- Extensive logging for debugging

### Testing

The project uses [Vitest](https://vitest.dev/) for testing:

```bash
npm test          # Run tests in watch mode
npm run test:run  # Run tests once (for CI)
npm run test:ui   # Run tests with UI
```

Test files are located in the `test/` directory and cover:

- Input validation utilities (`validators.test.js`)
- Roon helper functions (`roonHelpers.test.js`)
- Activity management logic (`activityHelpers.test.js`)
- Roon service core logic (`roonService.test.js`)
- Text formatting utilities (`formatting.test.js`)
- Error handling classes (`AppError.test.js`)
- Activity service integration (`ActivityService.test.js`)
- Request handlers (`handlers.test.js`)
- Web server and browser bridge (`server.test.js`, `webBridge.test.js`)
- Per-device zones, image handling and browse locking (`roonZones.test.js`, `roonImages.test.js`, `browseLock.test.js`)
- Docker image contents (`dockerignore.test.js`)

## Troubleshooting

### Connection Issues

- Ensure Roon Core is running and discoverable
- Check that both devices are on the same network
- Restart the app if pairing fails
- Verify firewall settings allow local network communication

### Web App Issues

- **Extension doesn't appear in Roon:** the server can't reach your Core. Check `ROON_HOST`, that both machines are on the same network, and on a Mac, Docker's Local Network permission
- **Check the server:** `docker logs roon-random-album` shows the connection to your Core, and `http://<host>:3000/api/health` returns `"paired": true` once the extension is enabled
- **Page won't load on your phone:** use the computer's network IP address, not `localhost`, and make sure the phone is on the same network
- **Shows "Disconnected":** the browser lost its connection to the server; it reconnects automatically when the server is back

### Audio Playback

- Confirm your output zone is powered on and available
- Check Roon's audio settings if no zones appear
- Volume control requires compatible Roon-managed devices

### Performance

- Genre list is cached for 1 hour to improve responsiveness
- Large libraries (>10,000 albums) may take longer for initial genre loading
- Session history is memory-only and resets on app restart

## Technical Notes

### Roon API Integration

- Uses official `node-roon-api` packages from Roon Labs
- Implements proper pairing and discovery protocols
- Handles real-time zone and transport updates
- Respects Roon's browsing and playback APIs

### Performance Optimizations

- **Image Caching**: Album artwork is cached in memory with LRU eviction to minimize Roon API calls
- **Genre Caching**: Genre lists are cached for 1 hour to improve responsiveness
- **Session History**: Up to 1,000 recently played albums tracked in memory to avoid repeats
- **Smart Prefetching**: Album metadata is prefetched during browsing for instant playback

### Security

- Content Security Policy prevents code injection; no scripts load from outside the app
- Sandboxed renderer with controlled IPC communication (desktop)
- No network access from renderer process (desktop)
- Secure token storage with OS-level encryption (desktop)
- All requests are validated, and the web server rejects requests from other websites
- The web app runs as a non-root user in Docker

**The web app has no login.** Anyone who can reach its port can control your Roon playback, so keep it on your home network and don't forward the port on your router.

## License

MIT License - see [LICENSE](https://github.com/markmcclusky/roon-random-app/blob/main/LICENSE) file for details.

## Contributing

Contributions welcome! Please:

1. Fork the repository
2. Create a feature branch
3. Test thoroughly with your Roon setup
4. Submit a pull request with clear description

## Support

For issues or questions:

- Check existing GitHub issues
- Verify Roon Core connectivity first
- Include the app version, which version you use (desktop or web), and your OS or Docker setup in reports
- Console logs help diagnose connection problems

## Acknowledgments

- Built with [Electron](https://electronjs.org/), [React](https://reactjs.org/) and [ws](https://github.com/websockets/ws)
- Integrates with [Roon Labs API](https://github.com/RoonLabs/)
- Uses official Roon API packages under Apache 2.0 license

---

**Note**: This application requires an active Roon subscription and compatible Roon Core installation.
