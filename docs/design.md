# Design

## Shape

- **Phone app** (`web/`): one page, plain TypeScript, saved to the iPhone Home Screen. It reads and
  writes Firestore directly, so a tap shows at once, both phones see each other's changes live, and
  the list works with no signal in the store and syncs later. A service worker keeps the page itself
  on the phone.
- **API** (`functions/`): one HTTPS function behind Firebase Hosting's `/api/**`. It serves agents,
  the one-time invite check, and voice capture.
- **Shared rules** (`functions/lib/core.js`): cleaning, limits, item ids and the add/re-open logic,
  used unchanged by the phone and the server.

## Items

One Firestore document per (list, normalized title). Checking off "Milk" keeps the document; adding
"milk" next week re-opens it and counts it. That history is the type-ahead and the row of "usual"
one-tap chips, and it makes adding idempotent across phones and agents.

## Access

- **People.** The owner makes an invite code per person (`admin.mjs invite Alex`), good for
  24 hours and three devices unless told otherwise. The phone signs
  in anonymously with Firebase Auth and sends the code once; the server marks that device as family
  (a custom claim). The sign-in lives in the Home Screen app's storage and does not expire, so nobody
  logs in again. Firestore rules admit only devices with the claim and check every write's shape and
  size. Revoking an invite removes its devices (they may keep working for up to an hour, the life of
  an issued sign-in token).
- **Agents.** Bearer tokens with a scope (`read`, `add`, `write`) and a set of lists. Only SHA-256
  hashes are stored. Revocation is immediate.
- **Nothing secret ships to the phone.** The page fetches Firebase's public web config from Hosting
  at run time. Voice capture uses Vertex AI under the function's own service account, so there is no
  model API key anywhere. `tools/deploy.sh` scans the bundle and asserts the gates after each deploy.

## Prompt injection

The lists are a place where text from one party is later read by another party's model.

1. Voice capture: the model has no tools and writes nothing. It returns proposals and the server
   cleans them. On the phone they are added at once with an Undo (since 2026-12-11; the owner asked
   for the fewest taps), because the only text the model reads there is the person's own words and
   the family's vendor names. A proposal that needs the person (a kind of business with no usual
   vendor on file) opens a short sheet instead. Its prompt treats the note and the vendor names as
   data to file, between markers. A vendor is linked only by id, and a "who" only to a name on a
   live invite.
2. Agents that write: `add` tokens cannot edit, check off or delete, and cannot rewrite the note of
   an open item. Everything an agent adds is labeled `agent:<name>` in the API and shown as
   "via <name>" on the phone.
3. Agents that read: responses carry a notice, a `source` on every item, and a `people_only` filter.
   See docs/api.md for the rules a reading agent should follow.
4. All text: invisible and control characters are removed, lengths are capped.

Limitation: a family member's own phone is trusted. Someone with an unlocked family phone can read
and change the lists.

## Capture on the phone

One box and one mic serve both lists. Hold the mic and talk, and letting go files it; or tap once
to start and again to stop. Typed text is added at once when it is one word or already on a list,
"buy X" goes straight to Shopping, and anything longer is sorted by the server, so the open tab does
not decide the list. The server gives the model today plus a 14-day calendar, so that "Wednesday" is
read off a list of dates rather than counted. The model picks the list, a short title, the date, a
kind of business ("dry cleaner"), a named business and a family member. The server, not the model,
links the family's usual vendor for that kind.

### Launch speed

Time from tapping the icon to a usable mic is the measure that matters. The page opens from the
service worker's cache and never waits on the network; the worker fetches the page in the
background and, when a deploy changed it, the app reloads into it while nothing is in progress.
The Firebase config is read from localStorage after the first run. A device that has joined
draws its lists from a localStorage copy and takes the mic at once; sign-in (a token refresh and an
account lookup) finishes while the person talks, and only sending the recording waits for it.
Launch timings are logged to the console as `[startup]` and kept in `localStorage.startup`.

iOS asks for the microphone again on every launch of a home-screen web app (WebKit bugs 215884
and 280394), which no page can change. The **iPhone Shortcut** sidesteps it: Apple's dictation,
then `POST /capture` with `commit: true` and a person's key, and the reply's `message` as a
notification. It can be started from Siri, the Action Button, the Lock Screen or Back Tap.
A native app would also keep the permission; it is not built (cost and upkeep).

## Who and where

An item may name **who** should do it (a family member) and **where**: a link to a vendor record
with a name, a location and the kinds of business it is the family's usual one for. Fixing a
vendor's location fixes every item linked to it. Members create and edit vendors from the phone;
agents can read them (`GET /vendors`) and link an existing vendor by id.

## Not built yet

- Texting items in (SMS). Sender numbers can be forged and a number needs carrier registration; an
  iPhone Shortcut calling `/capture` gives the same "say it and it is filed" without either.
- Reminders or notifications for due dates.
