# html2apk

Turn an HTML file or folder into an Android app (APK or AAB) from a web page on your own computer. Built on [Capacitor](https://capacitorjs.com).

- Live phone preview with multi-page navigation
- Icon studio: image, background, size, position, themed (monochrome) icon
- Capacitor plugins, splash screen, status bar, keyboard and web view settings
- Signed AAB for Google Play, with one-button publishing
- Install on a USB-connected phone
- Downloads missing build tools on first run

## Quick start

You need **Go 1.21+** to compile, and an internet connection.

```bash
go build -o html2apk .
./html2apk
```

Your browser opens `http://localhost:3000`. Press `Ctrl+C` in the terminal to stop.

On first run, installed tools are reused if suitable. Anything missing is downloaded to `~/.html2apk/tools`.

| Tool               | Accepted version              |
| ------------------ | ----------------------------- |
| Node.js (with npm) | 22 or newer                   |
| JDK                | 21 to 24                      |
| Android SDK        | Any SDK with `platform-tools` |

If the SDK is downloaded, you are asked to accept Google’s licenses in the terminal. The first build takes several minutes. Later builds reuse the cache and are much faster.

## Make an app

1. Choose a single HTML file, or a folder with `index.html` at its top level.
2. Enter the app name and an App ID such as `com.yourname.app`.
3. Optionally set the icon, plugins and app settings.
4. Tap an icon in the preview phone to try the app.
5. Press **Build APK**, then **Download APK** or **Install on phone**.

To install over USB, enable USB debugging on the phone and accept the prompt.

The APK is a **debug build** for testing. Use the AAB for Google Play.

Typing a known App ID restores its name, plugins, settings, icon and web files.

The preview runs your pages in a browser sandbox. Native plugins do not work there, so test them on a real phone.

## Signed AAB

Tick **Also build a signed AAB for Play Store** before building. `com.example.*` IDs are rejected.

A signing key is created for each app on its first AAB build, and the version code increases with every successful one.

### Back up your keys

Copy the whole `~/.html2apk/keys` folder somewhere safe. Each app has two files:

- `<appId>.jks`: the signing key
- `<appId>.json`: its password and last version code

Both are needed to sign updates. Never commit or share them.

## Publish to Google Play

### One-time setup

1. Create the app in Play Console and upload the first AAB by hand.
2. In Google Cloud, enable the **Google Play Android Developer API**.
3. Create a service account and download its JSON key.
4. In Play Console, under **Users and permissions**, invite the service account’s email and grant it release permissions for the app.

### Each release

1. Open **Publish to Google Play** and enter the key path, track and draft setting.
2. Build with the AAB box ticked.
3. Press **Push to Play Store**.

Keep **Save as draft** ticked until the app’s first release is live. A draft still has to be rolled out in Play Console.

Keep the service account key outside your web folder. The key path is remembered. `HTML2APK_PLAY_KEY` supplies it when none has been saved.

## Where files go

| Path                    | Contents                                             |
| ----------------------- | ---------------------------------------------------- |
| `./builds/<appId>/`     | APK, AAB, icon, settings and a copy of the web files |
| `~/builds/<appId>/`     | Used if the current folder is not writable           |
| `~/.html2apk/base/`     | Shared Capacitor project (default location)          |
| `~/.html2apk/keys/`     | Signing keys                                         |
| `~/.html2apk/tools/`    | Downloaded tools                                     |
| `~/.html2apk/build.log` | Full output of the latest build                      |

`./builds` is relative to the folder you start `html2apk` from. Set `HTML2APK_HOME` to move `~/.html2apk`.

## Troubleshooting

| Problem                          | Fix                                                                 |
| -------------------------------- | ------------------------------------------------------------------- |
| Port 3000 is already in use      | Stop the other `html2apk`, or whatever else uses the port           |
| A build step fails               | Read `~/.html2apk/build.log`                                        |
| No phone found                   | Check the cable and USB debugging, then accept the prompt           |
| `UPDATE_INCOMPATIBLE` on install | Uninstall the old app from the phone first                          |
| Google Play returns 403          | Check the service account’s permissions and that the API is enabled |
| Page looks old after an update   | Hard-refresh with `Ctrl+Shift+R`                                    |

## Development

```
main.go           launcher: finds or downloads tools, starts the server
packager.js       local server and build steps
release.js        AAB signing, publishing, static files, setup check
public/           web UI and phone preview
build.sh          cross-platform builds into dist/
```

The server and UI are embedded in the binary, so run `go build` again after editing them.

`sh build.sh` builds for Windows (x64), macOS (Intel and Apple silicon) and Linux (x64). ARM Linux is not supported.

The server listens on `127.0.0.1` only.
