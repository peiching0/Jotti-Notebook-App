# Jotti: manual test guide

Click-through checks for every feature in the app. Work through the parts in order, because later parts reuse the data from earlier ones. Tick each box as you go and write down anything that does not match.

Button and field names below come from the code. A label may differ slightly in the browser, and the guide says so where the code does not show the exact text.

## 0. Before you start

### Setup checklist
- [ ] The migrations are applied. All 22 tables exist in Supabase.
- [ ] `.env.local` has `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`. The service role key is also needed for the sign-in lockout (part 1.5) and for reminder delivery (part 12).
- [ ] `NEXT_PUBLIC_SITE_URL=http://localhost:3000`.
- [ ] Supabase dashboard, Authentication, URL Configuration: Site URL is `http://localhost:3000`, and that address is in the redirect URLs.
- [ ] Supabase dashboard, Authentication, Providers, Email: "Confirm email" is **off**. Registration signs you in at once, so with confirmation on, new accounts cannot get in without clicking an emailed link.
- [ ] Run `npm.cmd run dev` in the project folder and open http://localhost:3000.
- [ ] Open the browser developer tools (F12). Keep the **Console** tab visible and watch for red errors during every part.

### Test accounts
Use two accounts. Several parts need both.

| Account | Email | Password |
|---|---|---|
| A (main) | `alice@example.com` | `alice-password-1` |
| B (second) | `bob@example.com` | `bob-password-2` |

Use two different browsers, or one normal window and one private window, so both accounts can stay signed in.

### Features that need extra setup
| Feature | Needs | Without it |
|---|---|---|
| AI Study Assistant | `AI_API_KEY`, `AI_API_BASE_URL` ending in `/v1`, optional `AI_MODEL` | The tools show an error and change nothing (see part 14) |
| Reminder emails | `EMAIL_API_KEY`, `EMAIL_FROM_ADDRESS` | Reminders still appear in the app, but no email is sent |
| Reminders arriving at all | A scheduler calling `/api/reminders/dispatch` with `CRON_SECRET` | You trigger it by hand (part 12) |
| Password-reset email | Supabase email sending and `NEXT_PUBLIC_SITE_URL` | No reset email arrives |

---

## 1. Accounts and sign-in

### 1.1 Route protection (signed out)
- [ ] Open http://localhost:3000/. You are sent to `/sign-in`.
- [ ] Open http://localhost:3000/notes. You are sent to `/sign-in?next=/notes`.
- [ ] Open http://localhost:3000/notes/anything. You are sent to `/sign-in` with a `next` value.
- [ ] The sidebar does not appear on the sign-in page.

### 1.2 Register
- [ ] Click **Create an account**. The heading is "Create your account".
- [ ] Submit an empty form. Expect field errors, not a crash.
- [ ] Enter `not-an-email`. Expect "Enter a valid email address."
- [ ] Enter a valid email and a 7-character password. Expect "Password must be between 8 and 128 characters."
- [ ] Enter a 129-character password. Expect the same message.
- [ ] Register account A with a valid email and password. Expect to land on the dashboard, signed in.
- [ ] Sign out (part 1.6), then try to register account A's email again. Expect "That email address is already in use."

### 1.3 Sign in
- [ ] Enter the wrong password for account A. Expect "Invalid email or password."
- [ ] Enter an email that does not exist. Expect the same message, word for word.
- [ ] Enter the correct details. Expect to land on the dashboard.
- [ ] Sign in from `/sign-in?next=/tasks` after being redirected there. Expect to land on `/tasks`.
- [ ] While signed in, open `/sign-in` and `/register`. Expect a redirect to `/`.

### 1.4 Forgot and reset password
- [ ] Click **Forgot password?** and submit account A's email. Expect "If an account exists for that email, reset instructions have been sent."
- [ ] Submit an email that is not registered. Expect the same message.
- [ ] If Supabase email works: open the email, click the link, and enter a new password in "New password" and "Confirm new password". Expect a redirect to `/sign-in?reset=1` with the banner "Your password was updated. Sign in with your new password."
- [ ] Use the same link a second time. Expect "This reset link is invalid or has expired."
- [ ] Open `/reset-password` with no code. Expect that same message and a "Request a new link" link.

### 1.5 Lockout
Use account B, so you do not lock out your main account.
- [ ] Enter the wrong password 5 times in a row. On the next attempt, even with the right password, expect "Sign-in is temporarily locked after too many failed attempts. Please try again in a few minutes."
- [ ] Wait 15 minutes, or move on. Sign-in works again afterwards.

### 1.6 Sign out
- [ ] Open **Settings** and click **Sign out**. Expect `/sign-in`.
- [ ] Press the browser Back button. Expect to stay on the sign-in page, not see account data.

---

## 2. Dashboard and navigation

Sign in as account A with no data yet.

- [ ] The heading reads "Welcome back, ..." with a message for the day.
- [ ] The "Start your notebook" card shows "Create your first note to get started."
- [ ] Cards show empty states: "No upcoming deadlines", "No notes yet", "No goals for today", "Nothing to track yet".
- [ ] The sidebar has eight entries: Dashboard, My Notes, My Subjects, AI Study Assistant, Study Planner, Tasks & Assignments, Goals & Progress, Settings. Click each one. The current page is highlighted.
- [ ] The notification bell with the "Notifications" label is in the header, with no red badge yet.
- [ ] **Jump to** buttons: Notes, Tasks, Calendar, Planner, Goals, Flashcards, Subjects, Tags, Search, AI assistant, Reminders, Shared, Templates, Settings. Click each. All open a page, none show an error.
- [ ] Click **New note**. A page titled "Untitled note" opens. Go back to the dashboard and click **New note** again. Expect "Untitled note (2)".
- [ ] After creating notes, the dashboard shows the counts and the "Recently edited notes" card, newest first.
- [ ] Narrow the browser window below about 768 px. The sidebar becomes a **Menu** button. Open it, pick a page, and check the menu closes.

Known gap: the sidebar has no links for Search, Tags, Templates, Shared, Reminders, Notifications, Flashcards or Calendar. Use the **Jump to** buttons or the in-page links.

---

## 3. Notebooks, sections and pages

Go to **My Notes**.

### 3.1 Create
- [ ] With no data you see "No notebooks yet". Click **Create your first notebook**, type `Biology`, click **Create**.
- [ ] Add a section named `Cells` to that notebook (the "Add a section" button on the notebook row).
- [ ] Add a page titled `Cell structure` to the section.
- [ ] Expand and collapse the notebook and section with the chevron buttons.

### 3.2 Name rules
- [ ] Try an empty name, then a name of only spaces. Expect a validation error.
- [ ] Try a 101-character name. Expect an error. A 100-character name is accepted.
- [ ] Create a second notebook named `biology` (lower case). It is accepted, because names are case-sensitive.
- [ ] Create another notebook named exactly `Biology`. Expect it to be rejected as a duplicate.
- [ ] The same section name is allowed in two different notebooks.

### 3.3 Rename, move and delete
- [ ] Rename a page. The sidebar updates.
- [ ] Create a second section, then **Move** a page to it with "Move to section". With only one section you see "Create another section first to move this page."
- [ ] Delete a page. A confirmation appears. **Cancel** keeps it. **Delete** removes it.
- [ ] Delete a section that has pages. The confirmation mentions "and all its pages". After deleting, its pages are gone.
- [ ] Delete a notebook with sections. The confirmation mentions "and all its sections and pages".

---

## 4. The editor

Open the page `Cell structure`.

### 4.1 Title and description
- [ ] Change the title and click outside the box. It saves. Check the sidebar.
- [ ] A 101-character title is rejected.
- [ ] Add a description (placeholder "Add a short description"). A 501-character description is rejected.

### 4.2 Formatting toolbar
Type a few lines, then use the toolbar (labels: Bold, Italic, Underline, Highlight, Heading 1, Heading 2 and so on, Bulleted list, Numbered list, Checklist, Insert link, Remove link).
- [ ] Bold, italic, underline and highlight apply to selected text, and apply again to remove.
- [ ] Headings, a bulleted list and a numbered list work.
- [ ] A checklist: add items and tick or untick them. Ticked items show struck through.
- [ ] **Insert link**: enter `https://example.com` and click **Apply link**. The link opens in a new tab.
- [ ] Enter `javascript:alert(1)` or `not a url`. Expect an inline error, and no link is added.
- [ ] **Remove link** removes it.

### 4.3 Autosave and persistence
- [ ] Type some text. The status bar says "Unsaved changes", then "Saving…", then "All changes saved". This takes about 3 seconds after you stop typing.
- [ ] Reload the page (F5). Your text, formatting and checklist state are all still there.
- [ ] Sign out and in again. The content is still there.

### 4.4 Offline and recovery
- [ ] In the browser dev tools open **Network** and set it to **Offline**.
- [ ] Type some text. The status shows it has not been saved, and an error appears after the retries.
- [ ] Set the network back to **No throttling**. The text saves on its own within about 10 seconds.
- [ ] Optional: go offline, type, close the tab, reopen the page. Expect "Restored changes that were saved on this device but not yet synced."

### 4.5 Two tabs and conflicts
- [ ] Open the same page in two browser tabs as account A.
- [ ] Edit and save in tab 1. Tab 2 shows "This page was updated from another device."
- [ ] In tab 2, type something without reloading, then save. Expect the conflict panel "Nothing has been discarded. Your version is still in the editor." with three buttons: **Keep both (save mine as a copy)**, **Keep my version** and **Use the other version**.
- [ ] Try each button on a separate conflict. Check that nothing is lost with **Keep both**.

### 4.6 Length limit
- [ ] Paste a very long text of more than 100,000 characters. The counter shows "N / 100,000" and "Maximum length reached (100,000 characters). Further input is ignored."

### 4.7 Pin and favorite
- [ ] Use the pin and favorite buttons on the page. They toggle on and off, and the page keeps the setting after a reload. (The button text is not shown in the code, so look near the title.)

### 4.8 Attachments
- [ ] Click **Attach files** and choose a small image. It uploads and previews inline.
- [ ] Attach a PDF. It shows a row with **Download** and **Delete**.
- [ ] Click **Download**. The same file comes back.
- [ ] Try a file over 25 MB. Expect "{name} is larger than 25 megabytes."
- [ ] Try an empty (0 byte) file. Expect it to be rejected.
- [ ] Delete an attachment. Expect a confirmation, then the row is gone.
- [ ] Select several files at once. All are uploaded.

---

## 5. Subjects

Go to **My Subjects**.
- [ ] With none, you see "No subjects yet".
- [ ] Create a subject: name `Biology`, pick a color swatch, add a description. Click **Create subject**.
- [ ] Try a 101-character name, and a bad color code such as `red`. Both are rejected. `#A5D8FF` is accepted.
- [ ] Try a duplicate name. Expect an error.
- [ ] Edit the subject. Change the name and color, then **Save**.
- [ ] Open the editor for a page and use the subject picker to choose `Biology`. The page count on the subject card goes up.
- [ ] Click **View pages** on the subject. The page is listed.
- [ ] Delete the subject. The confirmation says its notes will no longer belong to any subject. Afterwards the page still exists, with "No subject".

---

## 6. Tags

Go to **Tags** (dashboard, **Jump to**).
- [ ] With none, you see "No tags yet".
- [ ] Create `exam`. Try a 51-character name, which is rejected.
- [ ] Create `Exam`. Expect it to be rejected as a duplicate, because tag names are not case-sensitive.
- [ ] Open a page and use the tag picker: choose a tag and click **Add**. The tag appears in "Applied tags".
- [ ] Click the tag. `/tags/{id}` lists the page.
- [ ] Add the same tag to a task if the task screen allows it.
- [ ] Click **Remove tag exam**. The tag leaves the page and the tag itself still exists.

---

## 7. Tasks

Go to **Tasks & Assignments**.
- [ ] With none, you see "No tasks yet".
- [ ] Add a task: title `Read chapter 3`, a due date, and priority High. Click **Add task**.
- [ ] A 201-character title is rejected. An empty title is rejected.
- [ ] Add one task with no due date and one with a due date in the past. The past one shows an overdue badge.
- [ ] Tick a task. It shows as done. Untick it. It returns to not done.
- [ ] Edit a task and click **Save**. Delete a task and confirm.
- [ ] Back on the dashboard, "Upcoming deadlines" lists tasks due today or later, soonest first. "Study progress" shows the task counts.

---

## 8. Calendar and events

Go to **Calendar** (dashboard, **Jump to**).
- [ ] The month grid appears with today highlighted. Step to the next and previous month.
- [ ] With no events, you see "No events this month".
- [ ] Add an event: title `Biology lab`, **Starts** tomorrow 10:00, **Ends** tomorrow 11:00. It shows on that day.
- [ ] Set **Ends** before **Starts**. Expect "The end time must not be before the start time."
- [ ] Leave a date empty. Expect "Enter a valid start date and time."
- [ ] Edit an event (**Save changes**) and delete one.
- [ ] Dashboard "Upcoming deadlines" shows the event with an "Event" badge.

---

## 9. Study planner and exam countdowns

Go to **Study Planner**.
- [ ] Switch between the view tabs. Use **Previous** and **Next** to step the period.
- [ ] With none, you see "Nothing planned for this period".
- [ ] Add a plan item: a title, a date this week, priority Medium, and a subject. Click **Add item**.
- [ ] Items are grouped by date. Tick one as done. The progress bar changes.
- [ ] Edit an item (**Save changes**) and delete one.
- [ ] In "Exam countdowns", add `Biology final` with a date 10 days away. It shows 10 days remaining. Add an earlier exam. The earlier one is listed first. Delete a countdown.
- [ ] Check the dashboard "Study progress" and "Daily goals" cards.

---

## 10. Goals and progress

Go to **Goals & Progress**.
- [ ] Add a goal: title `Finish the science project`, description. Click **Add goal**. It starts at 0% and not completed.
- [ ] A 201-character title and a 1,001-character description are rejected.
- [ ] Set progress to 50 with the number box and with the slider. Set it to 101 or -1. Expect it to be rejected.
- [ ] Click **Mark complete**. Progress becomes 100% and the goal shows "Completed".
- [ ] Edit and delete a goal.
- [ ] Click **Remind me**, choose a time in the future, click **Set reminder**. Expect "Reminder set for ..." and a **See all reminders** link. Choose a past time. Expect it to be rejected.
- [ ] Check the dashboard "Daily goals" card.

---

## 11. Search

Go to **Search** (dashboard, **Jump to**).
- [ ] Search for a word that is in a page title, a page body, a task title and an event title. All four appear, each with a type badge.
- [ ] Search is not case-sensitive. Searching `BIOLOGY` finds `biology`.
- [ ] Search for a word that exists nowhere. Expect "No results for ..." with a hint.
- [ ] An empty query and a query of only spaces show an error. A 201-character query is rejected.
- [ ] Characters such as `%` and `_` are searched as plain text, not as wildcards.
- [ ] Sign in as account B and search for a word from account A's data. Nothing is returned.

---

## 12. Reminders and notifications

Go to **Reminders** (dashboard, **Jump to**).

### 12.1 Create and manage
- [ ] With nothing to remind about, you see "You have no tasks, events or goals to be reminded about yet."
- [ ] With data: under "Remind me about" choose a task that has a due date.
- [ ] Choose "before the due date / start time", enter 1 day, click **Add reminder**. It appears as "Scheduled".
- [ ] Choose a task with no due date. Only "At a specific time" is allowed, with the note that the item has no due date.
- [ ] Choose "At a specific time" with a past time. Expect it to be rejected.
- [ ] Click **Change time**, set a new time, **Save**. Click **Cancel reminder** and confirm. Remove it when it is no longer active.

### 12.2 Delivery
Reminders only arrive when something calls the dispatch route.
1. Create a reminder for a specific time 2 minutes from now.
2. Wait until that time passes.
3. In PowerShell, call the route. Replace the secret with the value of `CRON_SECRET` from `.env.local`:
   ```
   Invoke-RestMethod -Uri http://localhost:3000/api/reminders/dispatch -Headers @{ Authorization = "Bearer <CRON_SECRET>" }
   ```
- [ ] The reminder changes to "Sent".
- [ ] The notification bell shows a red unread count.
- [ ] If email is configured, an email arrives at the account's address.
- [ ] Without the header, or with a wrong secret, the call returns 401. With `CRON_SECRET` unset, it returns 503.

### 12.3 Notifications
Go to **Notifications**.
- [ ] Unread items are bold with a blue dot. The header says how many are unread.
- [ ] **Mark as read** works on one item. **Mark all as read** works on all. The bell badge goes away.
- [ ] **Delete** removes one.
- [ ] With none, you see "No notifications yet".
- [ ] Sign in as account B. Account A's notifications are not visible.

---

## 13. Flashcards and study mode

Go to **Flashcards** (dashboard, **Jump to**).
- [ ] Create a deck `Cell vocabulary`. A 101-character name is rejected.
- [ ] Open the deck and add a card: front `Mitochondria`, back `Makes energy`. Empty fields and fields over 1,000 characters are rejected.
- [ ] Add at least 4 cards.
- [ ] Edit a card (**Save**) and delete a card (**Delete card**).
- [ ] Rename the deck (**Rename**, **Save**).
- [ ] Click **Study**. You see "Card 1 of N". Click **Show answer**. Mark some cards **I know this** and others **Needs review**.
- [ ] At the end, "Session complete" shows the Known and Needs review counts.
- [ ] Click **Study cards to review**. Only the "needs review" cards appear. Mark them all known, then try again. Expect an empty session that completes at once, or the **Study all cards** option.
- [ ] Click **Study again**. The deck restarts. The order may be shuffled.
- [ ] Delete the deck. The cards go with it.
- [ ] Sign in as account B. Account A's decks are not visible.

---

## 14. AI Study Assistant

Go to **AI Study Assistant**. Pick a tool, choose "A page of mine" or "Paste text", and click **Ask the AI**.

### 14.1 Without an API key
Leave `AI_API_KEY` empty.
- [ ] Run any tool. Expect an error such as "The AI service could not complete the request..." and a statement that your notes were not changed. The page content is unchanged.

### 14.2 Input checks (work with or without a key)
- [ ] Submit with no text. Expect "Please paste some text first."
- [ ] Paste more than 100,000 characters. Expect the over-the-limit message.
- [ ] With "A page of mine" and no page chosen, expect a validation error.

### 14.3 With a key
Set `AI_API_KEY`, `AI_API_BASE_URL` (ending in `/v1`) and optionally `AI_MODEL`, then restart `npm.cmd run dev`.
- [ ] **Summarize notes**: key points appear.
- [ ] **Organize notes**: a suggested subject, categories, tags and a structured version appear. Tick some suggestions and click **Apply selected suggestions**. Open the page. The subject and tags are applied. Tick "Replace the page content with the structured version" and apply. The page content is replaced.
- [ ] **Make flashcards**: edit a card, remove a card, set the deck name, click **Save as deck**. Open the deck in Flashcards. The cards are there.
- [ ] **Make a quiz**: pick answers, click **Check answer**. You see "Correct!" or "Not quite." and a running score.
- [ ] **Analyze reading**: Key arguments, Concepts, Definitions and Takeaways appear.
- [ ] **Explain a concept**: a plain-language explanation appears.
- [ ] While a request runs, "The AI is working on your request…" shows. The cancel button stops it.
- [ ] Use the wrong `AI_API_BASE_URL` on purpose. Expect the service-error message, and nothing changes.

---

## 15. Templates

Go to **Templates** (dashboard, **Jump to**, or the link in My Notes).
- [ ] With no section, you see "You need a section first" and a **Create a section first** button.
- [ ] With a section: ten templates are shown: Lecture Notes, Chapter Summaries, Reading Notes, Research Notes, Assignment Notes, Group Project Notes, Meeting Notes, Revision Notes, Exam Preparation Notes, AI Reading Analysis.
- [ ] Pick one, choose a section under "Create the page in", click **Create page**. A page with that template's headings is created in the section.
- [ ] Create the same template twice. The second page gets "(2)" in its title.

---

## 16. Sharing and access control

Needs account A and account B. Use two browsers.

### 16.1 Share
- [ ] As account A, open the share action for a notebook (on the notebook row) or a page. Enter `bob@example.com`, choose **View only**, click **Share**. Expect "Shared with bob@example.com".
- [ ] Try your own email. Expect an error.
- [ ] Try an email that is not registered. Expect an error.
- [ ] "People with access" lists Bob with his level.

### 16.2 View only
- [ ] As account B, go to **Shared** (dashboard, **Jump to**). The shared item is listed with a "View only" badge.
- [ ] Open it. The text is readable, and the page shows "View only. You can read this page but not change it." Editing is not possible.
- [ ] Open a shared notebook. `/shared/notebooks/{id}` lists its content.

### 16.3 Can edit
- [ ] As account A, change Bob's level to **Can edit**.
- [ ] As account B, reload. The page is editable. Make a change. As account A, reload. The change is there.

### 16.4 Revoke
- [ ] As account A, click **Revoke** for Bob and confirm.
- [ ] As account B, reload the shared page. Expect no access, and the item is gone from **Shared**.

### 16.5 Isolation
- [ ] As account B, copy the page URL of an account A page that was never shared (get it from account A's address bar). Open it. Expect not found or not authorized, and no content.
- [ ] Open `/subjects/{id}`, `/tags/{id}` and `/flashcards/{id}` with account A's ids. Expect nothing from account A.
- [ ] Account B's dashboard counts do not include account A's data.
- [ ] Account B cannot see account A's tasks, events, goals, reminders, notifications or attachments.

---

## 17. Export and import

### 17.1 Export
- [ ] On a page row, open the export action. Click **Export Markdown**. A `.md` file downloads. Open it. The text and formatting (headings, lists, bold) are there.
- [ ] If a PDF button is shown, export a PDF. The file opens and shows the visible text. Characters outside the standard Latin set may turn into `?`.
- [ ] Export a section and a notebook. Each downloads a file with its pages.
- [ ] As account B, try to download account A's export URL, for example `/api/export/page/{id}`. Expect an error, not the file.

### 17.2 Import
- [ ] On a section row, open **Export / Import**, click **Import file**, and choose a `.md` or `.txt` file. Expect "Imported 1 page".
- [ ] Open the new page. The content is there.
- [ ] Import the same file again. The new page's title gets "(2)".
- [ ] Try a file over 25 MB. Expect "The file is larger than 25 megabytes."
- [ ] Try an empty file. Expect an error.

---

## 18. Settings

Go to **Settings**.
- [ ] "Display name" and "About you" show your current values.
- [ ] Change the display name and click **Save profile**. Expect "Profile saved." The dashboard greeting shows the new name.
- [ ] Clear the display name. Expect an error. A 101-character name is rejected. An "About you" text of 501 characters is rejected.
- [ ] **Sign out** works.

Known gap: Settings has no change-password form and no delete-account option. Passwords can only be changed through **Forgot password?**.

---

## 19. Cross-cutting checks

- [ ] Loading: reload the dashboard on a slow connection (dev tools, Network, "Slow 3G"). A placeholder skeleton shows, then the cards.
- [ ] Errors: stop the network, use a form such as **Add task**. Expect a readable message, not a blank page.
- [ ] Empty states: every list page shows a helpful message when it has no data.
- [ ] Layout: check the dashboard, notes and one list page at desktop width, at about 800 px and at about 400 px.
- [ ] Keyboard: tab through the sign-in form and the sidebar. The focus outline is visible and Enter submits.
- [ ] Console: no red errors appear during any part above, apart from the ones you caused on purpose.
- [ ] Terminal: no server errors in the `npm.cmd run dev` window.

---

## 20. Recording results

For each failure, write down:
1. The part number and the step.
2. What you did and what you expected.
3. What happened instead, including the exact error text.
4. The browser console error and the terminal output, if any.

Send the notes in batches, grouped by part. That is the fastest way to get them fixed.
