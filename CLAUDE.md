# Family Lists: rules for sessions

- Run `npm run test:emulators` before any change to `functions/` or `firestore.rules` is called done.
- Deploy only with `tools/deploy.sh <project-id>`; it scans the bundle for secrets and asserts the gates.
- Never commit an invite code or an agent token, and never put either in the web bundle.
- No real names, stores, addresses or list contents anywhere in the repo, including tests, examples and prompts: use made-up ones (Sam, Alex, Elm Street Cleaners). Keep the project journal and security reviews outside the repo.
- Any model that reads list text gets no tools (docs/design.md, "Prompt injection").
- User-visible text is set with `textContent`, never `innerHTML`.
