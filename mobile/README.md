# Foreman for iOS and Android

The native phone app. It controls Foreman on your own computers: the requests waiting on you, your workspaces and their chats, what an agent changed. Work never runs on the phone. Why it exists and what was turned down: `docs/decisions.md`, 2026-11-25.

It is its own npm package, apart from the desktop app. Run every command here from `mobile/`.

## Run it

```bash
npm install
npx expo start
```

Scan the QR code with **Expo Go** (App Store / Google Play) on your phone. Expo Go must match the app's Expo SDK (58). With no computer paired, **Try with demo data** opens the app on a built-in demo computer.

To pair a computer, turn on phone access in Foreman on it (the device chip at the top of the sidebar → **Phone**): **Same Wi-Fi**, or **Anywhere (private)** through Tailscale (`docs/guide.md`, "Mobile access"). Then choose **Pair a computer** in the app and scan the QR code Foreman shows. Both screens show a six-digit code; approve on the computer.

## Install it on an Android phone (side-load)

A real build, not Expo Go. It needs JDK 17 and the Android SDK (platform `android-37.0`, build-tools 37.0.0, NDK 27.1.12297006, CMake 3.22.1); point `JAVA_HOME` and `ANDROID_HOME` at them.

```bash
npx expo prebuild --platform android   # generates android/ (ignored: it is made from app.json)
cd android && ./gradlew assembleRelease # on Windows: gradlew.bat assembleRelease
```

On Windows the native step trips over the 260-character path limit (`ninja: error: mkdir … No such file or directory` or `Filename longer than 260 characters`): Windows long paths must be on, the SDK's CMake 3.22.1 needs a Ninja of 1.12 or later in its `bin` (it ships 1.10, which can't use long paths), and the project should be built from a short folder (a copy of `mobile/` and `src/shared/` side by side, e.g. `C:\fmb\mobile` and `C:\fmb\src\shared`). A mapped drive (`subst`) doesn't help: Node resolves it back to the long path.

The APK is `android/app/build/outputs/apk/release/app-release.apk`, built for 64-bit ARM phones (`buildArchs` in `app.json`) and signed with the debug key, which is fine for testing and not for a store. Copy it to the phone and open it (allow **Install unknown apps** for the app you open it from), or with USB debugging on: `adb install -r app-release.apk`.

The Android build allows plain HTTP because same-Wi-Fi pairing uses it, and Android can't limit that to address ranges; the app accepts a plain-HTTP pairing link only for a private network address (`isLocalHost` in `src/api/pairing.ts`).

## Checks

`npm run typecheck` reads the desktop's `src/shared`, whose own imports resolve from the repository root, so run `npm install` there once too.

```bash
npm run typecheck     # the app, and the desktop's src/shared types it imports
npm run bundle:check  # bundles the app for iOS and Android, as a store build would
npm run web:export    # a web build, used only for screenshots of the demo
```

## How it is put together

- `app/`: screens, by Expo Router (a file is a route): the conversations (`index.tsx`), one workspace as a conversation (`workspace/`), its changes with line comments (`changes/`), its checks (`checks/`), New chat (`new.tsx`), pairing and computers.
- What the phone does to a workspace, besides answering and sending: the next git step at the end of its chat (`components/thread/ShipCard.tsx`, from the computer's `gitStatus`), the checks (`ChecksAttachment.tsx`, `app/checks/`), comments on lines of Changes sent as one review, more chats on the same branch and the chat's model, effort, Fast and Plan mode (`ModelPicker.tsx`), photos, the camera, files and a copied image (`pickImages.ts`), and rename, pin, labels and archive with Undo (`components/WorkspaceActions.tsx`, a long press on a conversation). Each is a call the computer already serves; they are pinned in `src/shared/phoneContract.ts`.
- `src/api/connection.ts`: one computer, live. The socket at `/api/ws` (`docs/server.md` §6), its snapshot and requests, and `call(method, ...args)` into the same API the desktop window uses, under the access this phone was approved with.
- `src/api/pairing.ts`: the pairing link, the six-digit code, and the credential the computer hands the app once (`client: 'app'`).
- `src/store/`: paired computers in the Keychain / Keystore (`computers.ts`), the provider every screen reads (`AppProvider.tsx`), what the conversation list shows across all computers (`select.ts`, `requestText.ts`), the space and repository it is narrowed to from the menu button's drawer (`scope.ts` for the spaces and the filter, `scopePreference.ts` for the saved choice, `components/ScopeDrawer.tsx`), with more than one computer paired, the one computer it shows (`computerPreference.ts`; `components/ComputerPicker.tsx` lists them first, Back returns to it), a chat followed live (`useChat.ts`), and the theme the phone chose, System, Light or Dark (`themePreference.ts`, set in Computers → Theme; `useTheme()` in `src/theme.ts` reads it).
- `src/demo/`: the demo computer. Not named `mock`: the repository refuses paths with that name.
- `src/components/`: what the conversation is made of (`thread/`: the messages, the answer bar, the composer) and the list row.
- `src/ui/`: the app's components. Screens compose them; colours, sizes and type come from `src/theme.ts` (the desktop's tokens), never raw values.

## Rules

- Import from the desktop with `@shared/...`. Use `import type` for types. A runtime import is only for a pure helper with no Node or Electron dependency (today `@shared/chatAppend`; `@shared/phoneMarkdown`, which reads the Markdown an agent writes for `ui/Markdown.tsx`; and `@shared/agentCapabilities`, whose type-only imports leave it import-free, for what the chat's agent can switch in the composer); Metro bundles it from `../src/shared`.
- Every control has an accessible label and role, a touch target of at least 48 points (Android's), and works with VoiceOver and TalkBack. State is shape, colour and a word, never colour alone. Coral (`accent`) is the Foreman mark only.
- Requests are answered where they appear. Nothing that can't be undone happens without a confirmation.
- English only for this first version (`docs/design-system.md`, i18n).

## Versions and the desktop

The app's version (`app.json`, 1.0.0 on) is its own, not the desktop's. Whether a phone and a computer can work together is the socket protocol's call: each states the range it speaks (`APP_PROTOCOL` in `src/api/connection.ts`; `src/shared/protocol.ts` for the desktop) and they use the highest both speak. With none in common the app says which side to update. Desktop releases that don't change the phone contract never need an app release.

When the app starts calling another method or reading another field, add it to `src/shared/phoneContract.ts` in the same change: that is what stops a desktop change from breaking apps already installed. Android's `versionCode` must go up with every APK or store upload.

## Not yet

Push notifications (they need a sender holding Apple's and Google's keys: no relay yet), store builds (EAS, signing, store listings), widgets, the share sheet, Face ID, terminals and previews, flows and channels. The mocks the design came from are outside the repository.
