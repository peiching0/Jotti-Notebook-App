# Jotti

Jotti is a digital notebook for students. It keeps notes, tasks, a calendar, study plans, goals, flashcards and an AI study assistant in one place, so a deadline, the notes for it and the revision cards for it live in the same app.

Built with Next.js 14 (App Router), React 18, TypeScript, Tailwind CSS and Supabase.

## Features

**Account and security**
- Register, sign in, sign out and reset a forgotten password by email
- Sign-in lockout after 5 failed attempts within 15 minutes
- Each student's data is private, enforced in the database with row-level security
- Profile with display name and a short bio

**Notes**
- Notebooks, sections and pages, with rename, move and delete
- Rich-text editor: bold, italic, underline, highlight, headings, bulleted and numbered lists, checklists and links
- Page description, pin, favorite and sorting
- Autosave with retry and offline recovery, plus conflict handling when two devices edit the same page
- Live updates when another device saves the same page
- File attachments up to 25 MB, with inline image preview
- Ten built-in templates (lecture notes, meeting notes, exam preparation and more)

**Organizing and finding**
- Subjects with colors and descriptions
- Tags on notes and tasks
- Search across your own pages, tasks and events

**Planning**
- Tasks and assignments with due dates and priorities
- Calendar with events
- Study planner with day, week and month views, and exam countdowns
- Goals with progress tracking
- Reminders on tasks, events and goals, delivered in the app and optionally by email

**Study tools**
- Flashcard decks with a study mode ("I know this" / "Needs review")
- AI Study Assistant: summarize notes, organize notes, make flashcards, make a quiz, analyze reading and explain a concept. Nothing in a note changes until you accept a suggestion.

**Sharing and portability**
- Share a page or notebook by email as view-only or can-edit, and revoke access at any time
- Export to Markdown or PDF, and import Markdown or text files

**Dashboard**
- Counts, study progress, upcoming deadlines, recently edited notes, today's goals and a quick "New note" button

## Getting started

### Requirements
- Node.js 18.17 or newer
- A free [Supabase](https://supabase.com) project

### 1. Install
```bash
git clone https://github.com/<my-username>/Jotti-Notebook-App.git
cd Jotti-Notebook-App
npm install
```

### 2. Set up the database
Apply the SQL files in `supabase/migrations/` to your Supabase project, **in filename order**. Either way works:

- **SQL Editor:** open each file in the Supabase dashboard's SQL Editor and run them one at a time, from `…000001_schema.sql` to `…000009_notifications.sql`.
- **Supabase CLI:** `npx supabase link --project-ref <ref>` then `npx supabase db push`. If it cannot connect, use the session-pooler address: `npx supabase db push --db-url "<session pooler URI>"`.

Run each migration once. To change the database later, add a new migration file instead of editing an old one.

### 3. Configure the environment
Copy the example file and fill in your values:
```bash
# macOS, Linux or Git Bash
cp .env.example .env.local

# Windows PowerShell
Copy-Item .env.example .env.local
```

| Variable | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Your project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | The publishable (anon) key. Safe to expose to browsers. |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server-side only. Bypasses row-level security, so never commit it or expose it to the browser. Used for the sign-in lockout and reminder delivery. |
| `NEXT_PUBLIC_SITE_URL` | Yes | Base URL of the app, for example `http://localhost:3000`. Used in password-reset links. |
| `AI_API_KEY` | No | Key for an OpenAI-compatible provider. Without it, the AI tools report that the service is not configured and change nothing. |
| `AI_API_BASE_URL` | No | Provider base URL including the version prefix, for example `https://api.openai.com/v1` |
| `AI_MODEL` | No | Model name. Defaults to `gpt-4o-mini`. |
| `EMAIL_API_KEY` | No | Email provider key (Resend) for reminder emails. Without it, reminders appear only in the app. |
| `EMAIL_FROM_ADDRESS` | No | Sender address for reminder emails |
| `CRON_SECRET` | No | Shared secret for the reminder dispatcher. Without it, the dispatch endpoint answers 503. |

In the Supabase dashboard, also set **Authentication, URL Configuration** to your site URL. While testing, you can turn off **Authentication, Providers, Email, Confirm email**, so new accounts can sign in straight away.

### 4. Run
```bash
npm run dev
```
Open http://localhost:3000, register an account and start writing.

## Reminders

Reminders are sent by a scheduled call to `/api/reminders/dispatch` with the header `Authorization: Bearer <CRON_SECRET>`. Run it every minute from any scheduler, such as Vercel Cron or Supabase `pg_cron`. Without a scheduler, reminders are saved but never delivered. During development you can trigger the call by hand.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the development server |
| `npm run build` | Create a production build |
| `npm start` | Run the production build |
| `npm run lint` | Run the linter |
| `npm run typecheck` | Type-check the project |
| `npm test` | Run the full test suite once |
| `npm run test:watch` | Run tests in watch mode |

## Testing

The automated suite covers the services, the document model, sync behavior, access control and the UI shell, using Vitest and fast-check for property tests. Database tests run against an in-process Postgres (PGlite) using the real migrations, so they check the row-level security rules without a Supabase project.

Some tests that cover Auth, Storage, Realtime and timing run against in-memory fakes, not a live project. `docs/manual-test-guide.md` is a step-by-step click-through for checking every feature in a browser.

## Project structure

```
src/
  app/            Pages, server actions and API routes (Next.js App Router)
  components/     React components, grouped by feature
  lib/
    core/         Shared types, validation, document model
    services/     One folder per feature (service, store, Supabase adapter, tests)
    sync/         Autosave, offline outbox, conflict handling, Realtime
    ai/           Prompts, provider adapter and response parsing
    export/       Markdown and PDF export, import
    …             planner, reminders, study, dashboard, ui helpers
supabase/
  migrations/     Database schema, access control, policies, search, notifications
tests/db/         Database-level tests (PGlite)
docs/             Manual test guide
```

Each service works through a small interface (a "store"), with a Supabase implementation behind it. This keeps the business rules testable without a database.

## Security notes

- Row-level security in Postgres is the authorization layer. Every table is owner-scoped, and shared items are readable or editable only through explicit shares.
- Passwords are hashed in the app before they reach Supabase, so the full 8 to 128 character range works.
- Secrets live in environment variables only. `.env.local` is git-ignored.
- AI requests go from your server to your chosen provider, and your note text is sent to that provider. Choose one that fits your privacy needs.
- The security rules have been tested against a local Postgres copy but have not been independently audited. Test with two accounts before inviting real users.

## Known limitations

- The sidebar does not link to Search, Tags, Templates, Shared, Reminders, Notifications, Flashcards or Calendar. They are reached from the dashboard shortcuts.
- Settings has no change-password form and no delete-account option.
- PDF export uses standard fonts, so characters outside the Latin set are replaced with `?`. Markdown export keeps all characters.
- Reminder due dates are treated as 00:00 UTC.

## License

No license has been chosen yet. Until one is added, all rights are reserved.
