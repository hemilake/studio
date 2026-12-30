# The iPhone app's API

Hemilake Studio for iPhone and iPad (`apps/studio-ios` in `hemilake/hemilake`) is a client of a running Studio. It shows the chats of the Chat workspace, private ones included, and nothing else: no projects, files, terminal or source control. This page is the contract between the two.

## Pairing

1. Settings › iPhone asks for a code (`POST /api/mobile/pairings`) and shows it as a QR of `hemilake-studio://pair?u=<origin>&c=<code>`.
2. The phone swaps the code for a token of its own (`POST /api/mobile/pair`). This is the only public route. A code has 10 characters, works once and dies after five minutes; ten wrong guesses in a minute stop all pairing until the minute passes. Pending codes live in memory, so a restart cancels them.
3. The token is an ordinary session token that names its row in `mobile_devices`. It lasts 90 days and renews itself like any other (`X-Refreshed-Token`), and it opens the same REST routes and `/ws` as the browser's.

Signing a device out (Settings, or the app) marks its row revoked, and `authenticateToken` and `authenticateWebSocket` refuse its token from the next request with `AUTH_DEVICE_REVOKED`. Sockets it has open are cut at once. A device cannot ask for a pairing code, so a lost phone cannot pair another that would outlive it.

A phone can also sign in with the user name and password: it logs in, asks for a code with that session and pairs itself, so it ends up with a device token too.

A Studio inside the Hemilake console (`CLOUDCLI_EMBED_ONLY=1`) pairs with the code only, since it refuses passwords. The code comes from a session the console signed in, and carries Studio's own address, not the console's.

Behind Cloudflare Access the app signs in the way `cloudflared access login` does and sends `cf-access-token` with every request. Studio does not take part. The Access application needs its binding cookie off (`enable_binding_cookie`): with it on, Access accepts the session only from the browser that signed in, and turns the app away right after a good sign-in.

## Routes

All under `/api/mobile`, answering `{ success, data }`. The app also uses the browser's routes for what has no mobile shape: models, accounts, commands, uploads, voice, shares, schedules, rename, archive, restore, delete, fork.

| Route | What it does |
|---|---|
| `GET /info` | API version, user, Chat workspace, its defaults, whether push is on |
| `GET /chats?filter=active\|private\|archived` | One page of chats, newest first, with running and needs-attention marks. `active` leaves private chats out: the app keeps them apart, behind Face ID |
| `POST /chats` | Creates a chat with its first message already sent |
| `GET /chats/:id` | Summary, last reply, pending permissions, the running turn, the queue and the draft |
| `GET /chats/:id/messages` | A page from the end. Tool output is cut to 1,500 characters and photos become an index |
| `GET /chats/:id/messages/:messageId` | One message with its tool input and output whole |
| `GET /chats/:id/messages/:messageId/images/:index` | One photo from the transcript |
| `POST /chats/:id/messages` | Sends, or queues behind the running turn (`started` or `queued`) |
| `POST /chats/:id/turn-options` | The options to send with `chat.edit-send` over `/ws` when a message is edited |
| `POST /chats/:id/stop`, `DELETE /chats/:id/queue`, `PUT /chats/:id/draft` | Stop, take back the queued message, save the draft |
| `POST /chats/:id/permissions/:requestId` | Answers a permission request or a question; 410 when it was already answered |
| `PUT` and `DELETE /chats/:id/activity` | Follows the run from a Live Activity |
| `GET /search?q=` | Titles and messages, grouped by chat |
| `GET /devices`, `DELETE /devices/:id`, `PUT /devices/current/push` | Paired devices and their notifications |

Sending goes over REST because a phone loses its socket often: `clientId` makes a retried request return the first answer instead of sending twice. Live events come from `/ws` with `chat.subscribe`, as in the browser.

A turn a phone queues starts as soon as the run ahead of it ends, and a message sent in the instant between the two joins it instead of overtaking it. The scheduled-message dispatcher's poll (every 30 seconds) is the fallback after a restart.

Editing the first message of a Claude chat starts a new transcript. The chat moves to it when it exists (`startsOver` in the run registry); before this, the answer went to a separate chat, in the browser too.

## Spoken turns

`options.spoken: true` on `POST /chats` and `POST /chats/:id/messages` says the answer will be read aloud, as it is in the car. Studio adds a `<spoken_answer>` block to that one message, asking for a short answer without tables, code or links. The block goes in the message and not in the system prompt, so the prompt cache survives, and the history, the shared page and the chat title leave it out. Only Claude gets it; other providers answer as usual.

## Notifications

Studio talks to Apple directly, with no relay. It needs an APNs key (developer.apple.com › Certificates, Identifiers & Profiles › Keys) and these variables:

| Variable | Value |
|---|---|
| `CLOUDCLI_APNS_KEY_FILE` | Path of the `.p8` file, or of a folder where it will be |
| `CLOUDCLI_APNS_KEY_ID` | The key's ID; not needed when the file keeps the name Apple gives it (`AuthKey_<id>.p8`) |
| `CLOUDCLI_APNS_TEAM_ID` | The team's ID |
| `CLOUDCLI_APNS_TOPIC` | The app's bundle ID; `com.hemilake.studio` by default |

A key added to the folder is used from then on, without a restart. Without a key everything else works, `GET /info` says `push: false`, and the app checks for news in the background when iOS lets it.

- A finished or failed turn reaches the phones when a phone started it. A device that asks for every chat also hears about turns started in the browser.
- A permission request or a question always reaches them, because the run waits for the answer.
- What the user turned off in Settings › Notifications stays off here.
- **A private chat never sends its title, its text or the name of a tool.** The phone shows a fixed sentence.
- Texts other than the reply are keys (`push.done`, `push.permission`…) that the app translates.
