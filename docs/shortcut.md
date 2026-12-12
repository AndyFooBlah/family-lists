# The "Add to Lists" iPhone Shortcut

The fastest way to add something: no app to open and no microphone prompt. The Shortcut takes
Apple's dictation, sends the text to `POST /api/v1/capture` with `commit: true`, and shows the
server's one-line `message` ("Tote at Bolt Hardware → Shopping") as a notification.

## Make a key for the person

```bash
node functions/admin.mjs --project <project-id> token "Alex phone" --scope add --lists shopping,todo --for Alex
```

The key can only add items by voice (it cannot read the lists), acts as that person ("I" means
them), and is revoked with `revoke-token "Alex phone"`, or along with the person's invite by
`revoke-invite Alex`. Shortcuts sync through iCloud, so the key is stored there too.

## Install

Build and sign the file with `tools/make-shortcut.py https://<project-id>.web.app …` (see its header), open it on the iPhone (from
the Files app, or Share → Shortcuts), tap **Set Up Shortcut**, paste the key when asked, then tap
**Add Shortcut**. Or build it by hand in the Shortcuts app:

1. **Text**: the key. **Set Variable** `Key` to it.
2. **Dictate Text** (stop listening: After Pause).
3. **Get Contents of URL**: `https://<project-id>.web.app/api/v1/capture`, method POST,
   header `Authorization` = `Bearer ` + `Key`, request body JSON: `text` = Dictated Text,
   `commit` = Boolean true.
4. **Get Dictionary Value** `message` from Contents of URL; another for `error`.
5. **Text** with both values; **Show Notification** with that text.

## Start it fast

- **Siri:** "Add to Lists".
- **Action Button** (iPhone 15 Pro and later): Settings → Action Button → Shortcut → Add to Lists.
- **Lock Screen / Control Center:** add a Shortcut control.
- **Back Tap:** Settings → Accessibility → Touch → Back Tap → Double Tap → Add to Lists.
