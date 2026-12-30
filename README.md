# Family Lists

A shared shopping list and to-do list for a household, built to be as quick as possible to use from
a phone.

- **Say it once.** Tap the microphone and say "milk, eggs, and pick up the blazer from the cleaners
  on Wednesday". A small AI model sorts that into a shopping item and a to-do item with a date and a
  store, with no list to pick first. An iPhone Shortcut does the same from the Action Button or
  Siri without opening the app.
- **Live and offline.** Every phone sees changes at once, and the list works in a store with no
  signal.
- **Who and where.** Each item records who added it and who checked it off. Items can be for a
  person ("Sam needs to…") and at a store, and the app remembers your usual dry cleaner or pharmacy.
- **No passwords.** Each person joins once per phone with an invite link and never signs in again.
- **Agents welcome, carefully.** Assistants get their own keys, limited to reading, adding,
  checking off or editing, and to named lists. Everything an agent writes is labeled, so another
  model reading the list later can tell people's words from an agent's. See
  [docs/design.md](docs/design.md), "Prompt injection".

It is a web app saved to the phone's home screen (tested on iPhone), backed by Firebase: Hosting,
Firestore, one Cloud Function, and Gemini on Vertex AI for voice. Each household runs its own copy
in its own Google Cloud project. It typically costs about $0.50 to $3 a month.

## Run your own

[docs/self-hosting.md](docs/self-hosting.md) walks through it: create a Firebase project, run
`tools/setup.sh`, deploy, and send invites. It also breaks down the cost.

## Documentation

- [Self-hosting and cost](docs/self-hosting.md)
- [Design and security](docs/design.md)
- [API for agents](docs/api.md)
- [The iPhone Shortcut](docs/shortcut.md)

## Working on it

```bash
npm test                 # unit tests
npm run test:emulators   # API and database rules against local emulators (needs Java 21)
npm run emulators        # local backend; then: npm --prefix web run dev
tools/deploy.sh <project-id>
```

Invites, keys and stores are managed with `node functions/admin.mjs --project <project-id> …`
(run it with no command for the list).

## License

The code is licensed under the [Apache License 2.0](LICENSE). The documentation is licensed under
[CC BY 4.0](LICENSE-CC-BY-4.0).
