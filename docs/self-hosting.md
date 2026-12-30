# Running your own Family Lists

Each household runs its own copy in its own Google Cloud project. Nothing is shared between copies,
and nobody else can see your lists. Setup takes about half an hour, most of it waiting for Google
to switch services on.

## What you need

- A Google account with a billing account (a credit card on file). The app fits within free
  allowances apart from a few cents of AI use; see [What it costs](#what-it-costs).
- A Mac or Linux computer with:
  - Node.js 22 and npm;
  - the Firebase CLI (`npm install -g firebase-tools`);
  - the Google Cloud CLI (`gcloud`);
  - Java 21, only if you want to run the full test suite locally.
- Phones that can save a web page to the home screen. Everything is tested on iPhone with Safari.
  The voice button ([docs/shortcut.md](shortcut.md)) is an iPhone Shortcut and needs a Mac to sign
  the file.
- Adults only. Voice capture uses Google's Gemini models, and Google's generative AI terms do not
  allow services that are likely to be used by people under 18. Give invites only to adults, or
  change the capture model in `functions/lib/capture.js` to a provider whose terms fit your family.

## 1. Create the project

1. Open the [Firebase console](https://console.firebase.google.com/), click **Create a project**, and
   give it a name. Firebase adds a short suffix to make the project ID unique, for example
   `family-lists-1a2b3c`. You will use that ID everywhere below. You can turn Google Analytics off.
2. In the project, open **Upgrade** (bottom left) and choose the **Blaze** pay-as-you-go plan. Cloud
   Functions and Vertex AI require it. Firebase offers to set a budget alert during the upgrade; a
   budget of $10 a month is far above what the app should cost.

## 2. Sign in on your computer

```bash
gcloud auth login
gcloud auth application-default login   # used by functions/admin.mjs to make invites and keys
firebase login
```

## 3. Get the code and run setup

```bash
git clone https://github.com/AndyFooBlah/family-lists.git
cd family-lists
firebase use --add            # pick your project; this writes .firebaserc, which git ignores
tools/setup.sh <project-id>   # add your billing account ID as a second argument for a budget alert
```

`tools/setup.sh` is safe to run again. It turns on the Google services the app uses and then:

- creates the Firestore database (in `nam5`, the United States; set `FIRESTORE_LOCATION` to choose
  another);
- turns on seven days of point-in-time recovery, delete protection and a daily backup;
- turns on anonymous sign-in, which is the only kind the app uses;
- registers the web app;
- creates the `lists-api` service account, which the API runs as, with access to the database,
  sign-in claims and Gemini, and nothing else;
- limits the public browser key to sign-in and the database, used only from your app's own
  addresses.

Firebase creates the browser key a minute or so after the web app. If the script says there is no
browser key yet, run it again.

Set `DRY_RUN=1` to see the commands without running them.

## 4. Deploy

If you are not on US Pacific time, tell the API your time zone, so that "tomorrow" and "Wednesday"
mean your days. Use a name from the
[tz database](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones):

```bash
echo 'LISTS_TIME_ZONE=America/New_York' > functions/.env   # git ignores this file
```

Then deploy:

```bash
(cd functions && npm ci) && (cd web && npm ci)
tools/deploy.sh <project-id>
```

The deploy script refuses to run with uncommitted changes to the app, so that what is live always
matches a commit. Commit your changes first, or set `ALLOW_DIRTY=1`.

The deploy script runs the tests and builds the page. It refuses to deploy if anything that looks
like a key ended up in the page. After deploying, it checks that the app loads and that the API and
database turn away anyone without an invite or a key. The first deploy takes several minutes while
Google builds the API. If the deploy asks whether to set up a cleanup policy for container images,
answer yes; otherwise old builds accumulate and are billed for storage.

Your app is now at `https://<project-id>.web.app`. To serve it from your own domain as well, add the domain in the
Firebase console (Hosting) and add `https://<your-domain>/*` to the browser key's allowed referrers
(Google Cloud console, APIs and services, Credentials); otherwise sign-in fails there.

## 5. Invite your family

Make one invite per person:

```bash
node functions/admin.mjs --project <project-id> invite Sam
```

The command prints a code and a link, once. Send each person their link. On the phone they:

1. open the link in Safari;
2. tap **Share**, then **Add to Home Screen**;
3. open the new icon (it signs in by itself, or asks for the code).

The name on the invite is how the app records who added, checked off or changed each item, so
use the name people go by. An invite takes new devices for 24 hours and
up to three times (`--hours` and `--max` change that). On an iPhone, Safari and the Home Screen icon
each count once. A device that has joined stays in after the invite closes; for a new phone, run
`invite Sam` again.
`node functions/admin.mjs --project <project-id> invites` lists invites, and `revoke-invite Sam`
signs that person's devices out.

## 6. Optional: the voice button and agents

- **Voice button.** An iPhone Shortcut adds items by voice without opening the app. Make a key per
  person and build the Shortcut as [docs/shortcut.md](shortcut.md) describes:

  ```bash
  node functions/admin.mjs --project <project-id> token "Sam phone" --scope add --lists shopping,todo --for Sam
  python3 -I tools/make-shortcut.py https://<project-id>.web.app /tmp/unsigned.shortcut
  shortcuts sign --mode anyone --input /tmp/unsigned.shortcut --output "Add to Lists.shortcut"
  ```

- **Agents** (an assistant that reads the shopping list, for example) get their own keys, limited to
  reading, adding, checking off or full editing, and to named lists. See [docs/api.md](api.md).
  Give each agent the least it needs. Read [docs/design.md](design.md), "Prompt injection", before
  letting an AI agent read the lists.

Keys and invite codes are shown once and stored only as hashes. Keep them out of git, chat logs and
web pages. `tokens` lists keys and `revoke-token "<name>"` turns one off immediately.

## Updating

```bash
git pull
(cd functions && npm ci) && (cd web && npm ci)
tools/deploy.sh <project-id>
```

Phones pick up the new version the next time the app opens. It may take one more launch, because
the page is cached for speed.

## What it costs

These are estimates for a household of two adults, as of December 2026, in US dollars. Google
changes prices, so check the [Vertex AI pricing page](https://cloud.google.com/vertex-ai/generative-ai/pricing)
and the [Firebase pricing page](https://firebase.google.com/pricing) before relying on them.

| Part | What it does | Typical month |
|---|---|---|
| Gemini Helium on Vertex AI | Turns each spoken or typed note into list items | $0.50 to $2.50 |
| Cloud Functions (Cloud Run) | The API | $0 (free allowance) |
| Firestore | The lists | $0 (free allowance) |
| Firestore backups and recovery | Seven days of history | under $0.01 |
| Hosting | The page | $0 (free allowance) |
| Artifact Registry | The API's container image (about 200 MB) | $0 to $0.10 |
| Cloud Build | Builds the API on each deploy | $0 (free allowance) |
| **Total** | | **about $0.50 to $3** |

The AI is the only part that grows with use. One capture sends about 1,350 tokens to the model (the
instructions, your list of stores and about 100 tokens for five seconds of speech) and gets about 400
back, counting the model's brief thinking. At $1.50 per million input tokens and $7.50 per million
output tokens (Vertex AI list prices for `gemini-helium` in December 2026), that is about half a cent
per capture. Ten captures a day come to about $1.50 a month.

Each person, each person's key and each agent key is capped at 200 captures a day, after which the
API refuses until the next day. The cap exists so that a lost key or phone cannot run up a bill: one
caller at the cap every day would cost about $30 a month. The cap is `CAPTURE_PER_DAY` in
`functions/lib/api.js`.

The free allowances belong to the Google Cloud billing account, so if you run other projects on the
same account they share them. Other costs only arise if something goes wrong. The budget alert from
step 1 or `tools/setup.sh` warns you by email if that happens.

## Turning it off

To stop all charges, delete the project in the Firebase console (**Project settings**, then
**Delete project**). That deletes the lists and backups too. To pause instead, revoke the invites
and keys; nothing then calls the model.
