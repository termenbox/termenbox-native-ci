# Termenbox native builds

This repo builds and publishes the optional Termenbox apps for Windows, Linux and Android from a named commit of the
(private) product source. The web client at [app.termenbox.dev](https://app.termenbox.dev) is the reference client; the
apps are optional and add nothing the browser cannot do.

## Downloads

See the [Releases](../../releases) of this repo. Each Release names the source commit it was built from and lists the
SHA-256 of every file.

| Platform | File | Signature |
|---|---|---|
| Linux | `.AppImage` | detached GPG signature `.AppImage.asc`, key in `termenbox-native.asc` |
| Android | `.apk` | signed with the Termenbox upload key; verify with `apksigner verify --print-certs` |
| Windows | `.exe` installer | **not yet signed**: Windows shows an "unknown publisher" warning. Check the SHA-256 against the Release text. |

There is no self-updater: download a newer build to update. The desktop apps' version is the Release's
(`wrapper-<version>`), and a `-beta` or `-nightly` suffix names the channel.

## Desktop downloads by channel

These addresses stay the same; append a file name (`Termenbox-linux-x64.AppImage`, its `.asc`, `termenbox-native.asc`,
`Termenbox-windows-x64-setup.exe` or `SHA256SUMS`). A channel's files are only replaced by a version that is not older.

| Channel | Address |
|---|---|
| Stable | `releases/latest/download/` |
| Beta | `releases/download/channel-beta/` |
| Nightly | `releases/download/channel-nightly/` |

A nightly desktop build is started by hand for now, as a `desktop_only` build: Windows and Linux only, with no Release of
its own. Nightlies are **not signed** (no `.asc`; check `SHA256SUMS`) and are published without approval, by a job that
holds no signing key.

## How a build runs

The `build` workflow is started with a source commit, by a release or by hand. Nothing builds from a pull request or a fork. The
workflow reads the source with a GitHub App limited to reading that one repo, builds on GitHub-hosted runners with no
signing material, and then a final job in the `stable` Environment, which alone holds the signing keys, signs and publishes.
The channel addresses are filled by a job without those keys.

## Native push (Android)

The Android app gets notifications through the project's push relay (a Cloudflare Worker, source `infra/push-relay`).
Two things live here and nowhere else:

| Secret | Used by | What |
|---|---|---|
| `GOOGLE_SERVICES_JSON` | `build` (android job) | the Firebase config of the Android app `dev.termenbox.app`; unset builds the APK with native push off |
| `FCM_SERVICE_ACCOUNT` | `deploy-push-relay` | the Firebase service-account JSON the relay sends with; set as a Worker secret |
| `TERMENBOX_PUSH_RELAY_SECRET` (the Cloudflare API token), `CLOUDFLARE_ACCOUNT_ID` | `deploy-push-relay` | a token for the project's account with Workers Scripts: Edit and D1: Edit |

Where to put them: `GOOGLE_SERVICES_JSON` as a repository secret (the build reads it); the three deploy secrets only in the
`push-relay` Environment, never at repository level, with a required reviewer and the branch policy `main`, so no other
workflow can read them. Prefer a Cloudflare account of the relay's own: the token's scope then cannot reach the project's
other Workers, and the relay's free quota is not shared with them.

Run `deploy-push-relay` by hand with a source commit; its summary prints the relay URL that each server sets as
`TERMENBOX_PUSH_RELAY_URL`.

## License

See `LICENSE` and the third-party notices shipped inside each app.
