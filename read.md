# Zoom KW

[Open Zoom KW](https://zoom-kw.vercel.app/) to start a browser call with up to nine participants, including the host. The interface is in Indonesian. Guests enter without registering.

## Start or join

1. Open the page. Your tile appears immediately. Type an optional name in **Nama Anda** to update your initials.
2. Choose **Mulai** (phone icon) to create a room. To join, enter the room ID in **ID panggilan** and choose **Gabung** (checkmark). An invitation link fills in the ID automatically.
3. Use the link icon to copy the invitation. Share it only with intended guests. Anyone with the room ID and an anonymous session can read the roster and join if space is available.
4. Camera and microphone start off. Each button requests permission for its own device. You can stay in the room if you deny permission. Screen sharing is available in supported desktop browsers.
5. Click a tile to focus it. Click again to return to the gallery. A green outline marks the current speaker. The timer measures your time in the call.
6. Hang up to release your seat and return to the lobby. An unexpected disconnect can hold a seat for 45 seconds plus the next cleanup cycle. If the room is full, retry when a seat opens.

## Run locally

Use Node.js 22.12+ or Node.js 24 and npm. Run these commands from the project directory.

```sh
npm ci
npm run dev
```

Open the localhost URL printed by Vite. Use HTTPS for access from other devices. The development server uses the Firebase project configured below. Use a separate test project for manual testing if you want to avoid touching production data.

## Configure Firebase

Create a Firebase web app, enable **Authentication → Sign-in method → Anonymous**, and create a Cloud Firestore database. Review and publish [firestore.rules](./firestore.rules) in the Firestore Rules tab. Remove conflicting open rules for the same paths. Preserve unrelated rules if the project serves other apps.

Create an untracked `.env.local` in the project root with your web app configuration.

```dotenv
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
VITE_FIREBASE_MEASUREMENT_ID=
```

Copy each complete value once. Restart Vite after editing. Vite includes these values in the browser bundle. Never put service account keys or permanent TURN credentials in VITE variables.

The app signs in anonymously when you start or join. Each page has its own in-memory identity. A room stores a map of guest IDs to presence records. Firestore rules enforce the nine-entry cap. Session-specific signaling documents carry connection information for each pair. WebRTC sends media between browsers. See [TURN.md](./TURN.md) for optional relay setup.

## Verify changes

```sh
npm run build
npm run preview
node --test tests/rtc.test.js
```

The Firebase rules test requires local Firebase emulators. In a separate terminal with the Firebase CLI and Java installed, create a local `firebase.json` with the following settings and start the emulators from this directory.

```json
{
  "firestore": { "rules": "firestore.rules" },
  "emulators": {
    "auth": { "port": 9098 },
    "firestore": { "port": 8189 }
  }
}
```

```sh
firebase emulators:start --only auth,firestore --project demo-local
```

In PowerShell, run the tests in a second terminal.

```powershell
$env:TEST_FIREBASE = "1"
node --test tests/firebase.test.js tests/rtc.test.js
```

For a browser check, open two tabs, create a room in one, and join from the other without granting media permissions. Turn on one microphone and the other camera, verify audio and video remotely, then switch roles. Use headphones to prevent feedback. Check that declining a permission still allows another call.

## Deploy

In Vercel use the Vite preset, build command `npm run build`, and output directory `dist`. Set the Firebase variables in the target environment before building. Redeploy after changing them.

A direct Vercel deployment leaves GitHub unchanged. If Git integration is active, a future production branch push can replace the live site. Keep your repository in sync with the version you want to serve.
