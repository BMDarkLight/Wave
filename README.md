<div align="center">

# Wave

**A lightweight, cross-platform, offline-first music player.**

Local library, real audio DSP, synced lyrics, and an opt-in tier of free online
catalogs — in a single portable app built on Rust + Tauri + React.

[![Build](https://github.com/BMDarkLight/Wave/actions/workflows/build.yml/badge.svg)](https://github.com/BMDarkLight/Wave/actions/workflows/build.yml)
[![Android Build](https://github.com/BMDarkLight/Wave/actions/workflows/android.yml/badge.svg)](https://github.com/BMDarkLight/Wave/actions/workflows/android.yml)
[![iOS Build](https://github.com/BMDarkLight/Wave/actions/workflows/ios.yml/badge.svg)](https://github.com/BMDarkLight/Wave/actions/workflows/ios.yml)
[![Rust](https://github.com/BMDarkLight/Wave/actions/workflows/rust.yml/badge.svg)](https://github.com/BMDarkLight/Wave/actions/workflows/rust.yml)
[![Frontend](https://github.com/BMDarkLight/Wave/actions/workflows/frontend.yml/badge.svg)](https://github.com/BMDarkLight/Wave/actions/workflows/frontend.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)

<img src="docs/screenshots/desktop-home.png" alt="Wave on desktop — Home" width="100%">

</div>

---

## Table of contents

- [Installation](#installation)
- [Highlights](#highlights)
- [Features](#features)
  - [Home & discovery](#home--discovery)
  - [Library, albums & artists](#library-albums--artists)
  - [Metadata editor](#metadata-editor)
  - [Three-tier search](#three-tier-search)
  - [Your own server and shares](#your-own-server-and-shares)
  - [Queue & playback](#queue--playback)
  - [Lyrics](#lyrics)
  - [Audio engine & DSP](#audio-engine--dsp)
  - [Playlists, favorites & folder sync](#playlists-favorites--folder-sync)
  - [Listening stats](#listening-stats)
  - [Desktop & OS integration](#desktop--os-integration)
  - [Command line](#command-line)
- [iOS](#ios)
- [Bluetooth sync](#bluetooth-sync)
- [Android](#android)
- [Command line interface](#command-line-interface)
  - [Library](#library)
  - [Playlists and favorites](#playlists-and-favorites)
  - [Playback](#playback)
  - [Hosting a server](#hosting-a-server)
  - [Tags and cover art](#tags-and-cover-art)
  - [Equalizer and playback settings](#equalizer-and-playback-settings)
  - [Stats](#stats)
  - [Terminal output](#terminal-output)
  - [Scripting and automation](#scripting-and-automation)
- [Screens](#screens)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Design goals](#design-goals)
- [License](#license)

---

## Installation

Wave installs as a normal desktop app and puts a `wave` command on your `PATH`.

| Platform    | Install                                                         |
| ----------- | --------------------------------------------------------------- |
| Debian/Ubuntu | `sudo apt install ./Wave_1.5.2_amd64.deb`                      |
| Fedora/RHEL | `sudo dnf install ./Wave-1.5.2-1.x86_64.rpm`                     |
| Arch        | `yay -S wave-music-player-bin`                                   |
| Flatpak     | `flatpak install app.bmdarklight.wave`                           |
| AppImage    | download, `chmod +x`, run                                        |
| macOS       | `brew install --cask wave`, or the `.dmg`                        |
| iOS | [Unsigned device IPA and Apple silicon simulator build](docs/INSTALL.md#ios) |
| Android | Install the APK for your device architecture |
| Windows     | `winget install BMDarkLight.Wave`, `choco install wave`, or the installer |

Grab the packages from the [latest release](https://github.com/BMDarkLight/Wave/releases).

See **[docs/INSTALL.md](docs/INSTALL.md)** for per-platform details, how the
`wave` command gets onto `PATH` on each system, and where the packaging sources
live.

---

## Highlights

| | |
|---|---|
| 🎧 **Offline-first** | Your library is local files plus a SQLite index. No account, no server, no telemetry. |
| ⚡ **Native audio** | Rodio + Symphonia + CPAL on desktop and iOS, Media3 ExoPlayer on Android. No web audio stack. |
| 🔍 **Three-tier search** | Filters the current view, then the whole library (lyrics included), then — only if you ask — the internet. |
| 🎚️ **Real DSP** | 10-band biquad equalizer, crossfade, gapless playback, and loudness normalization. |
| 📝 **Synced lyrics** | Auto-fetched from LRCLIB, highlighted line by line, importable and exportable. |
| 🌐 **Free catalogs** | Stream or download full-length tracks from Internet Archive, Audius, ccMixter, and Wikimedia Commons, and with Online play any song on Deezer. No keys or accounts. Off by default. |
| 🗄️ **Your own server** | Add a Plex, Jellyfin, Emby, Navidrome or other Subsonic server, a WebDAV folder, a DLNA server, Kodi, or an Audius account, and its music joins your library, streaming as it plays and cached for offline. Off by default. |
| 📱 **One codebase** | Windows, macOS, Linux, Android, and iOS — desktop and touch layouts from the same UI. |
| 🪶 **Portable** | A single native binary; no Electron, no heavy runtime. |

---

## Features

### Home & discovery

**Play** starts with the featured track. **Shuffle** mixes the available
recommendations, skipping tracks that are offline. Use the arrows beside a
shelf on desktop or swipe across the covers on a phone.

**Recently played** lets you replay a song or use its menu to queue it.
Returning to Home keeps your place in the shelves. Click the sidebar toggle
beside the centered logo to switch between full navigation and a compact strip
of icons and playlist artwork. You can also drag the divider inward to collapse
the sidebar or outward to expand it. Drag the top edge to move the window.

Desktop headings shrink as you scroll. The frosted background fades into the
page below. Turn off glass effects in Settings to remove the blur.

The interface screenshots use a sample library and simulated catalog results.

<img src="docs/screenshots/desktop-home.png" alt="Home screen with featured track, mix and album shelves" width="100%">

### Library, albums & artists

Point Wave at a folder and it scans, extracts tags, embeds cover art, and indexes
everything into SQLite. The library view is virtualized, sortable, and resizable,
with inline favorite toggles and a right-click menu for **Play Next**, **Add to
Queue**, **Add to Playlist**, **Edit Metadata**, **Go to Album**, and **Go to
Artist**.

On desktop, tab to a song title and press **Enter** or **Space** to play it.
The line beside the current track marks your place as you browse.

Supported formats: `aac`, `aiff`, `alac`, `caf`, `flac`, `m4a`, `m4b`, `m4p`,
`mka`, `mkv`, `mp1`, `mp2`, `mp3`, `mp4`, `oga`, `ogg`, `opus`, `wav`, `wave`,
`weba`.

<img src="docs/screenshots/desktop-library.png" alt="Library track list" width="100%">

Album and artist pages are generated from your tags — full-resolution cover,
tracklist, and a per-artist discography you can jump into from any track.

<img src="docs/screenshots/desktop-album.png" alt="Album page" width="100%">

### Metadata editor

Right-click any track, or use the **…** button on its row, and pick **Edit
Metadata** to fix title, artist, album, album artist, genre, year, track and
disc number, or to replace the cover art from an image file. Changes are
written into the audio file itself, not just into Wave's database, so they
survive a re-scan and other players see them too.

The track menu sits on every list Wave shows: the library, album and artist
pages, search results, and the played-tracks views. On narrow windows and on
touch the **…** button stays visible, since there is no right mouse button to
fall back on.

Albums get the same editor for every track at once, from **Edit metadata** on
the album page. Fields the tracks disagree on start blank and are left alone
unless you fill them in, so setting a year across an album never flattens
eleven different titles into one. Cover art picked there is re-encoded to a
bounded JPEG before it goes into each file.

An empty field clears the tag. Title, artist and album are the exceptions:
Wave falls back to the filename for those, so they always keep a value.

The editor works on Android too. Tracks there come from the folder picker as
documents rather than plain files, so Wave copies one into its cache, writes
the tags, and copies it back. If you granted the folder read-only access when
you added it, the editor says so and offers to add it again, which is enough to
upgrade the permission.

30-second previews aren't files Wave can rewrite, so the option doesn't appear
for them.

### Organize library

Enable **Settings → Library → Organize library** to unlock the organizer in
Library. Pick songs, albums, artists or playlists, then choose **Edit tags** for
a batch change. With Outside Sourcing enabled, **Find release** searches
MusicBrainz for each selected title and artist. Switch between songs to review
the release, recording and proposed tags. Only reviewed changes are saved.
Local files and downloads receive file tags. Wave remembers server corrections
locally and continues syncing every field you left alone.

### Three-tier search

Search widens only as far as it has to, and never touches the network on its own:

1. **Current view** — instant filter over whatever list you are looking at.
2. **Your library** — realtime SQLite search across title, artist, album,
   filename, **and lyrics**, with badges showing which field matched and a
   snippet of the matching lyric line.
3. **The internet** — an explicit button, never automatic. Off entirely unless
   you turn on **Outside Sourcing** and then **Search outside sources** under
   it in Settings.

<img src="docs/screenshots/desktop-search.png" alt="Library search with matched-field badges and lyric snippets" width="100%">

Tier 3 queries Deezer, iTunes, Audius, Internet Archive, ccMixter, and
Wikimedia Commons concurrently and groups the results by provider with their
licence line. Full-length audio starts playing as soon as the first bytes
arrive and can be saved to your library; Deezer and iTunes only expose
30-second previews, so those play but are never written to disk. A provider that fails degrades to an "unavailable"
section instead of breaking the search.

<img src="docs/screenshots/desktop-sources.png" alt="Remote source results grouped by provider" width="100%">

### Your own server and shares

Turn on **Outside Sourcing** in Settings, then choose **Add remote source**
(under Outside Sourcing on desktop, or the + in Media Source Folders on
mobile). For Plex, sign in through your browser, pick the server, pick its
music libraries. Where plex.tv can't be
reached, choose **Plex server** instead and enter the
server's address, plus its token unless the server lets your network in
without one. For Jellyfin or Emby, enter the server's address, your username
and password, then pick its music libraries; Wave keeps the server's sign-in
token, not your password. For Navidrome, Airsonic, Gonic and other Subsonic
servers, choose that option and enter the server's address, your username and
password.

Other places your music can live:

- **WebDAV folder**: Nextcloud, ownCloud, a Synology or QNAP share, rclone.
  Enter the folder's address and, if it asks for one, your login. Tags are read
  from the start of each file, and a `cover.jpg` next to the files becomes the
  album art.
- **DLNA or UPnP media server**: MiniDLNA, Serviio, Universal Media Server,
  Gerbera, or the one built into your NAS or router. Wave lists the servers it
  finds on your network, or you can enter one's address.
- **Kodi**: turn on remote control over HTTP in Kodi's settings, then enter its
  address and the username and password set there.
- **Audius account**: enter a handle and that account's uploads, favorites and
  reposts join your library. No sign-in, since all of it is public.

The tracks join your library, albums, artists and search, marked with a small
cloud.

**Bluetooth.** Pair the systems and connect Bluetooth PAN or tethering.
Open **Devices → Bluetooth**, enter the other Wave’s Bluetooth IP and port
and pair the Waves. Shared libraries and **Play there** work in either
direction across the PAN. **Host audio** lets you select the Wave playback
output. Windows can receive system Bluetooth media through AudioPlaybackConnection.
Linux can route a Bluetooth media input to a chosen output using pactl and
PipeWire or PulseAudio. On macOS and Android, use Wave playback over PAN.

**Wave devices.** With Outside Sourcing on, Wave looks for other copies of
Wave on your network whenever it runs, and says when it finds one. Choose
**Share libraries** and the other device asks its owner first. Each side then
picks what the other may see: everything, nothing, or songs chosen in the same
picker used to add songs to a playlist. Paired devices find each other again
on their own, even after one gets a new address.

Waves find each other with the LAN beacon from
[Radii](https://github.com/BMDarkLight/Radii): each broadcasts a short hello
on UDP port 7101 and answers the ones it hears, so it works even where
devices hear each other only one way, such as on a phone's hotspot. If two
devices still don't see each other, choose **Enter address** on the Devices
page and type the address the other one shows under **This device**. What
this opens on your network, and its known limits, are in
[SECURITY.md](SECURITY.md).

A machine doesn't have to keep the app open to share. `wave serve start` runs a
background server from the same binary: by default, other Waves pair with it
over the LAN and Subsonic players can browse and stream the library. Choose
`--mode instance` to also start the playback daemon, so the machine is an
always-on Wave node. See [Hosting a server](#hosting-a-server) and
[`docs/cli.md`](docs/cli.md#hosting-a-wave-server).

- Each device gets its own playlist, named after it, listing everything it
  shares. While the device is off or away, the playlist stays and its songs are
  marked offline; they leave your library until it is back.
- Songs you already have are not added twice. Wave compares the audio itself,
  ignoring tags, so a song renamed on one device still counts as the same. A
  different recording with the same name (a live take, a remaster) is kept, and
  shows the cloud while it plays from the other device.
- A song from another device appears only once its title, artist, album and
  cover are in, so nothing fills in after the fact.
- **Devices**, in the sidebar on desktop and in Library on a phone, lists
  them with a live dot, what each can see, and "Playing from you" while one
  plays your music. It shows who is waiting for an answer, pairs with Waves
  nearby, searches again on request, and holds this device's name. It is
  hidden while Outside Sourcing is off. Deleting a device's playlist forgets
  the device on both sides.
- **Play on another Wave.** The Devices panel (the output name in the player
  bar, or the devices button in Now Playing on a phone) lists your paired
  Waves. Pick one and the music moves there, picking up where it was, while
  this device stays the remote: the queue, skip, seek and volume all work as
  before. A song the other Wave already has plays from its own copy; any other
  streams from this one and is not added to its library. Pick this device to
  bring the music back. If the other Wave goes away, playback comes back here,
  paused.
- **Stay reachable in the background**, on the Devices page, keeps Wave answering your other Waves
  after you close it: in the tray on desktop, with a notification on Android.

- Playback starts while the track is still downloading, then the whole file is
  kept in the cache, so the next play is instant and works offline. Seeking
  ahead fetches that part first.
- A song you also have as a local file shows once, and the local copy plays.
- If the server can't be reached, its tracks grey out, except the ones already
  cached, which keep playing.
- **Download** keeps a server track for good as a local file.
- The shared cache size is a setting (2 GB on desktop, 1 GB on Android by
  default), with a button to clear it.
- On Android, remote music only loads on Wi-Fi unless you turn on **Use
  cellular data**.
- Pull down on Home or Library (or press refresh on desktop Home) to rescan
  your folders and sync your servers, at most once every 30 seconds.

How it works: [`docs/backend/remote-library.md`](docs/backend/remote-library.md).

### Queue & playback

An in-memory queue independent of your playlists: reorder by drag, remove
individual entries, queue a track next, shuffle, and repeat off / one / all.
Previous rewinds the current track if you are more than three seconds in.

**Song coupling** links two songs so they always play back to back, in the
order you choose, like an intro and the track it leads into. It holds with
shuffle on or off. Turn it on in Settings, then pick **Couple With…** from a
song's menu.

**Playlist mashing** mixes several albums and playlists into one shuffled
queue. Turn it on in Settings, press the link button at the top right of an
album or playlist, and pick the others to mash in. While the mashup plays the
shuffle button becomes a link; press it to shuffle the mashup again.

A **sleep timer** pauses playback after 15 to 90 minutes, or when the current
track ends. The volume eases down over the last ten seconds, and resuming
picks up where it stopped. Set it in the volume and equalizer panel on
desktop, from the moon button on the Android Now Playing screen, from the tray
menu, or with `wave playback sleep`.

**Playback speed** runs from 0.5x to 2x without changing pitch. It lasts
until Wave closes, so the next launch always starts at normal speed. Set it in
the volume and equalizer panel on desktop, in the Now Playing sheet on
Android, or with `wave playback speed`.

The **seek bar is the track's waveform**: the part already played is lit, and
you can click or drag anywhere on it to jump there. While a track plays, the
bars around the playhead rise and fall with the music. A track is analysed
the first time it plays, and the shape is saved in the library so it shows
straight away after that. Streams and previews keep a plain slider. On
Android the waveform sits on the Now Playing screen; the mini player keeps its
thin bar. Turn off **Waveform seek bar** in Settings for a plain slider, which
also stops Wave from analysing tracks for it.

<img src="docs/screenshots/desktop-queue.png" alt="Queue panel" width="100%">

### Lyrics

On desktop, click the playing song’s title or artwork to open or close the lyrics panel.

Lyrics are fetched automatically from [LRCLIB](https://lrclib.net) when a song
starts (toggleable), stored with the track, and highlighted line by line in sync
with playback. You can also import your own `.lrc` files, export everything as a
backup, and restore a lyrics backup into matching library tracks later.

<img src="docs/screenshots/desktop-lyrics.png" alt="Synced lyrics panel" width="100%">

### Audio engine & DSP

- **10-band graphic equalizer** (31 Hz – 16 kHz) built from real biquad peaking
  filters, with presets and ±12 dB per band, applied live without a gap.
- **Crossfade** up to 8 seconds between tracks.
- **Gapless playback** for continuous albums.
- **Volume normalization** that pulls quiet and loud tracks toward the median
  loudness of your queue without clipping.
- **Audio output device switching** at runtime.

<img src="docs/screenshots/desktop-equalizer.png" alt="Equalizer, crossfade and gapless controls" width="100%">

On Android, tap the sliders in **Now Playing** to adjust the equalizer and
playback speed. If you opened the player over Search, tap the artist or album
to browse it. Back returns to your search with the query intact.

<img src="docs/screenshots/android-eq.png" alt="Android: Bass, treble, speed and equalizer" width="30%">

### Playlists, favorites & folder sync

Open a playlist and select its picture, or choose **Playlist options** → **Choose
picture**. Wave saves a thumbnail locally, so moving the original file is safe.
To return to the carousel, choose **Use album covers**. Wave cycles through up
to four distinct covers in playlist order. Turning off animations or reducing
motion keeps the first cover still.

As you scroll, the large cover fades into a thumbnail beside the playlist name.
Scroll farther and the compact header keeps the title and controls in reach.
On desktop the column headings stay visible as you scroll. Click **Title**,
**Album**, **Duration** or **#** to sort. The number stays with the song and
shows its original playlist position.

<img src="docs/screenshots/desktop-playlist.png" alt="Playlist artwork with the desktop sidebar collapsed" width="100%">

With both sidebars open, Wave hides the album column when space is tight.
The number column grows to fit the longest position in the playlist.

<img src="docs/screenshots/desktop-playlist-compact.png" alt="Four-digit playlist positions beside cover art with Lyrics open" width="100%">

Create, rename, delete, import, and export playlists (`m3u` and `json`).
**Favorites** and **All Local Files** are permanent seeded playlists. Any playlist
can be *linked to a folder* — Wave then re-scans that folder on demand and keeps
the playlist in step with what is actually on disk.

<img src="docs/screenshots/desktop-settings.png" alt="Settings — playlists, lyrics and music sources" width="100%">

### Listening stats

Total listening time, play counts, and ranked top songs, artists, albums, and
genres — computed locally from your own playback history.

<img src="docs/screenshots/desktop-stats.png" alt="Listening statistics" width="100%">

### Desktop & OS integration

- **Opens your files.** Wave registers for common audio formats, so a double
  click or "Open With" plays a song in the **mini player**, a small window
  that stays on top. If Wave is already running, the files go to it. Drop
  songs on the window to play them, or drop a folder to make a playlist that
  stays in step with it (also under **Add a folder as a playlist** in the
  sidebar).
- **System tray / menu bar** icon: one click plays or pauses, a double click
  brings Wave up, and the menu shows what is playing, transport controls,
  your playlists and the mini player.
- **Menu bar and shortcuts.** On macOS, a full menu bar. Everywhere,
  Cmd/Ctrl with: Right/Left to skip, Up/Down for volume, O to open files,
  Shift+O to add a folder, N for a new playlist, F or K to search, U for the
  queue, L for lyrics, Shift+M for the mini player, and Space to play or
  pause.
- **OS media controls** — the platform's own now-playing widget, media keys, and
  lock-screen artwork stay in sync.
- **Close-to-tray** — choose whether the close button quits Wave or hides it.
- **Light and dark themes**: follows the system's light or dark setting on
  macOS, Windows, Linux and Android and switches along with it, or stays on
  the one you pick in Settings.
- **Single instance** — a second launch hands off to the running app instead of
  starting a competing audio engine.
- **Updates itself.** With **Auto update** on, Wave downloads a new release in
  the background and offers **Restart to update** when it is ready. The
  package is signed, and Wave checks the signature before installing it. This
  works for the Windows installer, the macOS app and the AppImage; `.deb` and
  `.rpm` installs ask for your password once. Copies from Flatpak or the AUR
  say which command updates them instead.

### Command line

The same binary runs headless, with everything the app can do: the library,
playlists, playback with a live dashboard, tags, the equalizer, and listening
stats. Its JSON output, event stream, and batch input make it a dependable
backend for scripts and other programs. See
[Command line interface](#command-line-interface) for the full guide.

<img src="docs/screenshots/cli-landing.png" alt="wave --cli: the Wave mark, a summary of the library and what is playing, and the first commands to try" width="100%">

---

## iOS

Wave runs on iPhone and iPad with iOS 15 or later. Add songs or a folder
through Files. Wave copies external imports into **On My iPhone → Wave → Imports**
(or **On My iPad**) so they stay available after the picker closes. Changes to
the original folder do not automatically update the copy. Files already in
Wave’s Documents folder can be added directly.

Playback supports background audio, lock screen controls and Bluetooth.
The device IPA is **unsigned** and requires signing before installation. See
[installing on iOS](docs/INSTALL.md#ios) for the simulator and device builds.

Right-sided window controls sit at the top corner. The Wave icon aligns with
Search and the window buttons on Home.

<img src="docs/screenshots/windows-toolbar.png" alt="Windows Home with raised sidebar and corner controls" width="100%">

## Bluetooth sync

Connect your headphones or speaker before starting. On Android, open
**Settings → Audio output** to choose a connected Bluetooth device or follow
the system default. If a device is missing, enable **Media audio** for it in
Android’s Bluetooth settings. Disconnecting a selected device pauses playback
and returns Wave to the system default.

In **Settings → Bluetooth sync**, start the metronome and move **Visual delay**
until the flash coincides with the click. Fine-tune in 5 ms steps, then stop
the test. The saved delay adjusts lyrics, waveform and progress without moving
the song’s playback position. On phones this follows Bluetooth routing.
Desktop settings follow Wave’s selected output. If your system default switches
to wired audio, use **Reset** to clear the delay.

<img src="docs/screenshots/android-bluetooth-sync.png" alt="Android audio output selection and Bluetooth timing test" width="320">

## Android

Android is a first-class target, not a resized desktop build. The Rust core still
owns the library and the queue, but decoding and output go through **Media3
ExoPlayer** over JNI so `content://` URIs from the Storage Access Framework play
directly — no copying your music into app storage.

- Touch layout with bottom tabs for Home, Search and Library, a slim mini
  player, and a full **Now Playing** sheet you can drag to dismiss. The
  Library tab gathers all songs, favorites, albums, artists, listening
  history and playlists in one list, and Settings opens from the gear on
  Library.
- When a song has synced lyrics, tap the cover to read along, or keep watching
  the cover and Now Playing turns to the lyrics as the first verse starts.
- **Glass effect** and **Animations** switches in Settings swap the blurred
  panels for solid ones and make every transition instant, for slower phones.
  With animations on, **Reduce motion** fades pages and sheets in place
  instead of sliding them.
- **Your own server streams over Wi-Fi only** unless you allow mobile data
  in Settings. Add a server from the + in Media Source Folders.
- **SAF folder picker** and scanning — grant a folder once, keep your files where
  they are.
- **Background playback that behaves like a music player.** Music keeps
  playing with the screen off and after you swipe Wave out of recents; open it
  again and the UI comes back to what is playing. Pause, then swipe the
  notification away, and Wave closes for good with your queue saved for next
  time.
- **Media notification and lock screen** with the Wave icon, cover art,
  a seek bar and shuffle / repeat buttons. The same controls answer Bluetooth
  headphones, car head units (title, artist and position over AVRCP) and
  headset buttons.
- **Interruptions handled**: a call or a navigation prompt holds the music
  and it picks up again afterwards; unplugging headphones or another app
  starting playback pauses it.
- **Search** offers recent artists before you type. Tap a name to search your library.
- The five icons below playback control lyrics, the queue, the sleep timer, devices and sound, from left to right.
- **Back** closes the top sheet first. From Queue or Lyrics it returns to the
  cover, then to the screen underneath. Open an album from Search and Back
  restores your query. At Home, press Back twice within two seconds to exit.
- **Updates itself.** With **Auto update** on (the default, at the end of
  Settings), Wave looks for a newer GitHub release at launch and downloads
  the APK for your phone in the background, with its progress in a
  notification. When it is done, a notification says the update is ready;
  tap it to install. Android asks you to confirm the install. Turn it off and
  Settings shows a **Check for updates** button instead. Desktop builds
  update themselves too, see [Desktop & OS integration](#desktop--os-integration).
- Built for `arm64-v8a` and `armeabi-v7a`, `minSdkVersion 24`.

<div align="center">

<img src="docs/screenshots/android-home.png" alt="Android: Home" width="30%">
<img src="docs/screenshots/android-library.png" alt="Android: Library" width="30%">
<img src="docs/screenshots/android-now-playing.png" alt="Android: Now Playing" width="30%">

<img src="docs/screenshots/android-lyrics.png" alt="Android: Synced lyrics" width="30%">
<img src="docs/screenshots/android-queue.png" alt="Android: Up next" width="30%">
<img src="docs/screenshots/android-albums.png" alt="Android: Albums" width="30%">

<img src="docs/screenshots/android-playlist.png" alt="Android playlist picture and controls" width="30%">
<img src="docs/screenshots/android-recent.png" alt="Android: Recent artists" width="30%">
<img src="docs/screenshots/android-search.png" alt="Android: Library search" width="30%">

<img src="docs/screenshots/android-sources.png" alt="Android: Remote sources" width="30%">

</div>

Details: [`docs/backend/android.md`](docs/backend/android.md).

---

## Command line interface

`wave` with arguments runs as a command-line tool instead of opening the
window. Every feature of the app is there, and it works well both for people at
a terminal and for programs driving it.

```bash
wave --cli        # the landing screen: library summary, what's playing, first steps
wave --help       # every command
wave tracks --help
```

Library commands work any time, even while the app is open. Playback runs in a
small background service, started by the first playback command, with its own
tray or menu-bar icon (play/pause, next, previous, playlists). While the
desktop app is open, it owns playback and the CLI's playback commands step
aside.

Anywhere a command wants a **track**, you can give its full id, the first few
characters of the id (`3f2a91c4`, any prefix that matches only one track), or
the path to the audio file. A **playlist** can be given by name (any case, or
just the start of it when that is unique) or by id.

### Library

```bash
wave tracks import ~/Music            # scan folders or files into the library
wave tracks import a.flac b.mp3       # several at once
wave tracks list                      # everything, sized to your terminal
wave tracks list "Late Night Drive"   # one playlist's tracks
wave tracks query solveig             # search title, artist and album
wave tracks info 4a72a8cc             # every detail of one track
wave tracks remove 4a72a8cc           # drop it from the library (the file stays)
```

<img src="docs/screenshots/cli-tracks.png" alt="wave tracks list: a table of short ids, durations, artists, albums and titles" width="100%">

An import reports how many tracks were new and lists anything it skipped, with
the reason, such as an unreadable file or a second copy of a song already in
the library.

### Playlists and favorites

```bash
wave playlists list
wave playlists create "Road Trip"
wave playlists add-track "Road Trip" 68a9c5c6
wave playlists remove-track "Road Trip" 68a9c5c6
wave playlists info "Road Trip"
wave playlists rename "Road Trip" "Long Drive"
wave playlists export "Long Drive" drive.m3u    # .m3u, .m3u8 or .json
wave playlists import ~/Downloads/mix.m3u       # paths may be relative to the file
wave playlists sync "Rainy Sunday"              # re-scan a folder-linked playlist
wave playlists delete "Long Drive"

wave favorite add 4a72a8cc
wave favorite list
```

<img src="docs/screenshots/cli-playlist.png" alt="wave playlists info: the playlist's id and track count, then its tracks in order" width="100%">

### Playback

```bash
wave play "Late Night Drive"     # a playlist, by name or id...
wave play 4a72a8cc               # ...or a single track
wave playback pause              # also: resume, stop, next, previous
wave playback seek 1:30          # or 90, or a step: +10, -15
wave playback sleep 30           # pause in 30 minutes; also 1h30m, end, off
wave playback speed 1.25         # 0.5 to 2; also 125%, or a step: +0.25
wave queue add 68a9c5c6          # to the end of the queue
wave queue next 68a9c5c6         # straight after the current track
wave queue list
wave queue remove 3              # positions as queue list shows them
wave queue shuffle on            # omit on/off to toggle
wave queue repeat all            # off, one or all
wave devices list
wave devices switch "External Headphones"
wave devices volume 60%          # or 0.6, or a step: +10, -10
wave playback shutdown           # stop the background service
```

`wave now` is a live dashboard of what's playing: the track, a progress bar,
volume, output device, shuffle and repeat, the sleep timer when one is set,
and the next two tracks. It redraws in place until you press Q or Ctrl-C, and
`wave now --once` prints a single frame. Left and Right seek five seconds, Up
and Down go to the previous and next track, and Space pauses and resumes.
Press L to show the lyrics of the playing track under the status, following
along line by line when they are synced; `wave now --lyrics` starts with them
showing.

While the CLI plays, your keyboard's media keys and the system's now-playing
controls (Control Center on macOS, MPRIS on Linux) work too, with or without
`wave now` open.

```bash
wave lyrics show                 # lyrics of the playing track, as text
wave lyrics show e541104d --timestamps
wave lyrics show --live          # follow along as the track plays
wave lyrics fetch                # look up the playing track on LRCLIB
wave lyrics fetch e541104d --force
```

Lyrics come from the file's tags, a sidecar `.ttml`, `.elrc`, `.lrc` or
`.txt` file beside it, or LRCLIB. `wave lyrics fetch` saves what it finds to
the library, and the live views look a track up on their own when it has no
synced lyrics yet.

<img src="docs/screenshots/cli-now.png" alt="wave now: the playing track with a progress bar, volume, device, repeat mode and the next two tracks" width="100%">

<img src="docs/screenshots/cli-queue.png" alt="wave queue list: the queue in order with the current track marked" width="100%">

### Hosting a server

The same `wave` binary can host the library in the background, without a window:

```bash
wave serve start                                  # both APIs, LAN scope, beacon on
wave serve start --mode instance --name "Living Room" --port 50800
wave serve start --service subsonic --scope loopback --user music --password secret
wave serve start --scope internet                 # Subsonic only, no beacon
wave serve start --share nothing                  # pair only after approval
wave serve config --port 60000 --beacon off       # saved for the next start
wave serve status
wave serve peers                                  # found, pending and paired
wave serve accept phone --share everything
wave serve decline tablet
wave serve stop
```

`--service` picks the API (`wave` peers, `subsonic` players, or `both`),
`--scope` picks who may connect (`loopback`, `lan` by default, or `internet`),
and `--beacon on|off` controls LAN discovery (on for LAN Wave servers, off
otherwise). `--scope internet` forces Subsonic only: no `/wave/` API and no
beacon, with conflicting `--service` or `--beacon on` rejected. `--mode instance`
also starts the playback daemon. `--share` sets the default scope given to a
paired device; `nothing` also holds new pairing requests for approval, as does
`--auto-accept off`.

Other Wave apps find a LAN server and pair with it as usual. An unrestricted
server answers the pairing request itself, so the GUI doesn't stall waiting for
someone at the server. Use `serve peers` to see discovered, waiting and paired
devices, then `serve accept ID [--share ...]` or `serve decline ID` when you've
restricted sharing. These commands go through the same loopback management
socket as `serve stop`. Subsonic-compatible players connect to
`http://<address>:50800/rest/` with the
user name and password printed on the first start (or set with `--user` and
`--password`). The generated password is shown once, then stored owner-only in
`wave-server.json`; `wave serve status` deliberately never prints it.

`serve config` changes saved settings and prints `applies_on_restart`; it never
changes a running server. `serve status` reports active settings while running
and saved ones while stopped, including `service`, `scope` and `beacon`, with
`pid` null when stopped. At `internet` scope the address clients use depends on
your router and port forwarding — Wave does not discover a public IP. The APIs
are plain HTTP, so credentials and music are unencrypted: keep the server on a
trusted network, or put it behind a reverse proxy with TLS if you expose it
beyond one. Management stays on a token-authenticated loopback socket at every
scope. See [`docs/cli.md`](docs/cli.md#hosting-a-wave-server) for every flag,
validation rule, JSON field and supported Subsonic endpoint.

### Tags and cover art

```bash
wave metadata get 4a72a8cc
wave metadata set 4a72a8cc --title "Harbour Lights" --year 2023 --genre "Dream Pop"
wave metadata set 4a72a8cc --genre ""          # an empty value clears the tag
wave metadata cover-set 4a72a8cc cover.jpg     # into the file and the library
wave metadata cover-export 4a72a8cc cover.jpg  # the full-size embedded cover
```

Tags are written into the audio file itself, so other players see them too,
and the library is updated to match. The fields are `--title`, `--artist`,
`--album`, `--album-artist`, `--genre`, `--year`, `--track-number` and
`--disc-number`.

### Equalizer and playback settings

```bash
wave dsp eq-show                 # the current curve, drawn
wave dsp presets                 # flat, bass-boost, rock, jazz, vocal, ...
wave dsp preset rock
wave dsp eq-band 1k +3           # one band, by number (1-10) or frequency
wave dsp eq-set 3 2 0 -1 -1 0 1 2 3 2   # all ten bands, 31 Hz to 16 kHz
wave dsp bass +4                 # or treble: a dial that reshapes the curve
wave dsp eq-disable              # also: eq-enable, eq-reset
wave dsp crossfade 3             # seconds, 0 to 8; 0 turns it off
wave dsp gapless on
wave dsp export my-eq.json       # and wave dsp import my-eq.json
```

Gains run from -12 to +12 dB. With playback running, changes are heard at
once; otherwise they are saved for the next time Wave plays.

<img src="docs/screenshots/cli-eq.png" alt="wave dsp eq-show: equalizer, gapless and crossfade settings, and a bar per band" width="100%">

### Stats

```bash
wave stats summary               # totals and the top tracks, artists, albums, genres
wave stats recent                # recently played
wave stats most                  # most played, by listening time
wave stats artists --limit 10    # also: albums, genres
```

<img src="docs/screenshots/cli-stats.png" alt="wave stats summary: total listening time and plays, then top tracks, artists, albums and genres" width="100%">

### Terminal output

Output fits the terminal it lands in. Tables size their columns to the window
and stack rather than wrap when it is narrow. Colour is dropped when output
goes to a pipe or a file, or when `NO_COLOR` is set; `--color always|never`
overrides both. Block characters fall back to ASCII on consoles that cannot
draw them, or when `WAVE_ASCII` is set. Progress from a long import goes to
stderr, so `wave tracks import ~/Music > log.txt` keeps the file clean.

Shell completions are built in:

```bash
wave completions zsh > ~/.zfunc/_wave     # also bash, fish, elvish, powershell
```

### Scripting and automation

Add `--json` to any command and the output becomes a stable contract that
other programs can rely on: JSON on stdout when the command succeeds, a JSON
error on stderr when it fails, and nothing else on either. Every documented
shape carries a schema version, so a program can tell what it is talking to.

<img src="docs/screenshots/cli-json.png" alt="wave --json playback status piped through jq, showing the state, title, position and queue position" width="100%">

Failures exit with a status and a matching `kind`, so callers can branch
without reading messages:

| Exit status | `kind` | Meaning |
|---|---|---|
| 0 | | Success |
| 1 | `general` | Something went wrong, such as an unreadable file |
| 2 | `usage` | A wrong command, flag, or value, such as `dsp bass 30` |
| 3 | `not_found` | No such track, playlist, file or cover |
| 4 | `no_daemon` | Playback is not running |
| 5 | `conflict` | A name already taken, a protected playlist, or the app owning playback |

```bash
$ wave --json playlists rename Nope Other
{"code":3,"error":"Playlist not found: Nope","kind":"not_found","ok":false}
```

**Follow playback** as it happens, instead of polling: `wave now --json
--watch` writes one JSON line per change (track, state, volume, queue, a seek)
until playback stops.

<img src="docs/screenshots/cli-watch.png" alt="wave now --json --watch piped through jq, printing an event line for each change: playing, paused, the next track, and the end" width="100%">

**Send many requests at once** with `wave batch`, which reads them from stdin,
runs them in order, and answers each on its own line. A request can be a
command line, a JSON array of arguments, or a JSON object with an `id` that
comes back in its answer. One failed request does not stop the rest.

<img src="docs/screenshots/cli-batch.png" alt="wave batch reading four requests from a heredoc and printing a result line for each, with the duplicate playlist reported as a conflict" width="100%">

**Pass many tracks** to any command that takes one by putting `-` in its place
and listing them on stdin, one per line, NUL-separated, or as a JSON array:

```bash
find ~/Music/Jazz -name '*.flac' | wave favorite add -
wave --json tracks query solveig | jq -r '.[].id' | wave queue next -
printf '%s\n' a.flac b.flac | wave playlists add-track "Road Trip" -
```

The full contract, with every JSON shape, every event, and the batch format, is
in [`docs/cli.md`](docs/cli.md).

---

## Tech stack

### Frontend
- **React** + **TypeScript** + **Vite**

### App shell
- **Tauri 2** (lightweight native shell)

### Backend / audio engine
- **Rust**
- **Rodio** + **Symphonia** + **CPAL** — desktop playback
- **Lofty** — writing edited tags back to files
- **Media3 ExoPlayer** (JNI) — Android playback (`content://` / SAF-friendly)

### Storage
- **SQLite** — music library, playlists, listening history, settings

### External services (all optional)
- **LRCLIB** — lyrics
- **MusicBrainz** + **Cover Art Archive** — metadata and cover art enrichment
- **Deezer**, **iTunes**, **Audius**, **Internet Archive**, **ccMixter**, **Wikimedia Commons**: remote search tier
- **yt-dlp** and **Deno**, downloaded on request, plus paired Waves and public **Invidious** and **Piped** servers: Online play
- **GitHub Releases** — the update check at launch (Settings, Auto update)

---

## Project structure

```text
Wave/
├── src/                         # React + TypeScript frontend
│   ├── components/             # UI building blocks (incl. dialogs/)
│   ├── hooks/                  # Frontend behavior hooks
│   ├── utils/                  # Shared helpers
│   │   └── player.ts           # Typed wrapper around Tauri backend commands
│   └── App.tsx                 # Application shell and view routing
├── src-tauri/                  # Rust/Tauri backend
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── android-src/            # Android Java, resources and keep rules (applied by scripts/configure-android.sh)
│   ├── vendor/                 # Vendored tauri-plugin-media-session (Android media session + notification)
│   └── src/
│       ├── app/                # App paths, settings, single-instance runtime logic
│       ├── android/            # Android JNI: ExoPlayer, SAF, media bridge
│       ├── audio/              # Playback engine, DSP, loudness normalization
│       ├── integrations/       # Tray and OS media-control integration
│       ├── os_media/           # Windows-specific media integration
│       ├── sources/            # Remote song sourcing: providers, cache, downloads
│       ├── cli/                # Headless CLI: parsing, rendering, one module per command group
│       ├── commands.rs         # Tauri invoke command handlers
│       ├── cover_art.rs        # Cover art extraction and caching
│       ├── dto.rs              # Shared DTOs between backend and frontend
│       ├── enrichment.rs       # MusicBrainz / Cover Art Archive / LRCLIB lookups
│       ├── error.rs            # Backend error definitions
│       ├── library.rs          # SQLite-backed library and playlist logic
│       ├── listen.rs           # Play history and listening statistics
│       ├── metadata.rs         # Track metadata extraction
│       ├── path_validation.rs  # Safe path validation helpers
│       ├── playback_daemon.rs  # Background playback daemon and IPC
│       ├── tag_edit.rs         # Writing edited tags back to audio files
│       ├── lib.rs              # Tauri backend composition root
│       └── main.rs             # Native process entry point
├── scripts/                    # Android project setup and release signing helpers
├── docs/
│   ├── backend/                # Backend API and architecture documentation
│   └── screenshots/            # Images used by this README
└── README.md
```

### Backend layout notes

- The backend lives in `src-tauri/`; `tauri.conf.json` is inside that directory, not at the repository root.
- `src-tauri/src/lib.rs` is the GUI/backend composition root where state and Tauri commands are registered.
- `src-tauri/src/main.rs` selects between GUI mode, CLI mode, and the playback daemon at startup.
- `src/utils/player.ts` is the frontend-facing wrapper around the backend command surface.
- Detailed backend API docs live in [`docs/backend/README.md`](docs/backend/README.md).
- Android ExoPlayer + SAF details: [`docs/backend/android.md`](docs/backend/android.md).
- Remote sourcing (providers, streaming cache, downloads): [`docs/backend/sources.md`](docs/backend/sources.md).
- Equalizer and filter math: [`docs/backend/dsp.md`](docs/backend/dsp.md).

---

## Getting started

### Prerequisites

- **Node.js** (LTS)
- **Rust** and **Cargo**
- **Git**

Verify:

```bash
node -v && rustc --version && cargo --version
```

### Install dependencies

```bash
npm install
```

### Run in development

```bash
npm run tauri dev
```

This starts the frontend and the native backend together. Opening the plain Vite
URL in a browser will not work — the UI needs the Tauri backend behind it.

### Build for production

```bash
npm run tauri build
```

This produces the installers for your platform — `.deb`, `.rpm` and AppImage on
Linux, an NSIS installer on Windows, `.app` and `.dmg` on macOS — under
`src-tauri/target/release/bundle/`.

Packaging inputs (desktop entry, installer hooks, distro manifests) live in
[`packaging/`](packaging); see [docs/INSTALL.md](docs/INSTALL.md).

### Android

Prerequisites on top of the ones above:

- **Android SDK** with a platform and build tools, and the **NDK** (r27 or
  newer). Point `ANDROID_HOME` at the SDK and `NDK_HOME` at the NDK.
- **JDK 17** or newer for Gradle.
- **CMake** and **Ninja** on `PATH`; `opusic-sys` builds the Opus library with
  them for Android targets.
- The Rust targets, installed through rustup:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi
```

Then generate the Gradle project and apply Wave's Android parts to it:

```bash
npm run android:init
bash scripts/configure-android.sh
```

`tauri android init` alone produces a stock Tauri project with no audio engine.
`configure-android.sh` adds Wave's Java sources, icons, manifest permissions,
the Media3 dependencies and the ProGuard keep rules (the same step CI runs). Run
it again after every `android:init` and after editing anything under
`src-tauri/android-src/`. Then:

```bash
npm run android:dev                                  # run on a connected device or emulator
npx tauri android build --target aarch64 --apk       # build an APK for 64-bit phones
```

APKs land in `src-tauri/gen/android/app/build/outputs/apk/<abi>/release/`.
`--target aarch64 armv7` also covers older 32-bit phones. With no `--target`
Tauri builds all four ABIs, including the x86 ones emulators use, which need
those Rust targets installed as well.

To sign a release build, set `ANDROID_KEY_BASE64` (the keystore, base64
encoded), `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` (plus
`ANDROID_STORE_PASSWORD` if it differs) and run
`bash scripts/setup-android-signing.sh` before building. CI does the same with
repository secrets.

If Rust fails with `can't find crate for 'core'` for an Android target, the
`cargo` on `PATH` is not rustup's (a Homebrew Rust, for example) and has no
Android standard library. Put `~/.cargo/bin` first on `PATH`.

How playback, the media session and background play work on Android, and what
to check on a phone after changing them:
[`docs/backend/android.md`](docs/backend/android.md).

### Optional: remote sources

Wave works fully offline. On first run it asks whether to use **Outside
Sourcing**; it stays off unless you pick it, and can be changed in Settings
any time. Searching the internet for music is a second switch under it,
**Search outside sources**, and does nothing while Outside Sourcing is off.

No catalog needs a key or an account. When nothing in your library matches a
search, Wave looks online by itself.

Deezer and iTunes only serve 30-second previews; previews play but are never
saved to your library. Full-length audio comes from Audius, Internet Archive,
ccMixter, and Wikimedia Commons. Audius tracks can be saved only when the
artist allows downloads.

**Online play** plays Deezer results in full, with the song found on YouTube.
Turning it on downloads yt-dlp and the Deno runtime from their own GitHub
releases, after you agree, checks each against its published checksum, and
keeps them up to date. When YouTube can't be reached from this computer, Wave
asks your paired desktop Waves, then public Invidious and Piped servers, and
says so only if none of them can. Android plays through paired desktop Waves
and public servers, so it installs nothing. Right-click a result, or use its
⋯ button, to open its artist's or album's page from Deezer. Played songs can
be saved to your library as you go: just the song, its album, or everything by
its artist.

Streaming from your own server, a WebDAV or DLNA share, Kodi, an Audius
account or your other Waves is **Outside Sourcing** itself. Nothing contacts
them while it is off.

---

## Design goals

- **Fast startup**
- **Low memory usage**
- **Clean architecture**
- **No unnecessary dependencies**
- **Long-term maintainability**

---

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**, with additional terms permitted under AGPLv3 Section 7. See [LICENSE](LICENSE).

This means: you're free to use, study, modify, and redistribute this code, including running it as a network service — but any modified version (or service built on one) must also be released as source under AGPL-3.0, must keep author attribution intact, and must be clearly marked as a different, unaffiliated project (see the Trademark Notice below and the additional terms in [LICENSE](LICENSE)).

### Trademark Notice

"Wave," the Wave name, and its logo/branding are **not** licensed under AGPL-3.0 and are not covered by the code license above. They are trademarks/branding of the original author. The AGPL-3.0 license grants rights to the *source code* — it does not grant permission to use the "Wave" name, logo, or branding for a fork, modified version, or derivative service.

If you fork or modify this project, please:
- Use a different name and logo that isn't confusingly similar to "Wave"
- Clearly state that your version is unaffiliated with and not endorsed by the original project

## Author

Built with ❤️ by **Behdad**
