import { KEYBOARD_SHORTCUTS } from '../../../shared/browserSafe'

interface HelpSectionLink {
  readonly id: string
  readonly label: string
}

const HELP_SECTIONS: readonly HelpSectionLink[] = [
  { id: 'help-getting-started', label: 'Getting started' },
  { id: 'help-screens', label: 'Screens overview' },
  { id: 'help-practice-session', label: 'Practice session step by step' },
  { id: 'help-shortcuts', label: 'Keyboard shortcuts' },
  { id: 'help-analytics', label: 'Analytics' },
  { id: 'help-data-safety', label: 'Data and safety' },
  { id: 'help-reminders', label: 'Reminders' },
  { id: 'help-updates', label: 'Updates' },
  { id: 'help-troubleshooting', label: 'Troubleshooting and FAQ' }
] as const

const ISSUES_URL = 'https://github.com/DemonDisguise/codeforces_companion/issues'

export function HelpPage(): React.JSX.Element {
  return (
    <section className="page-container help-page" aria-labelledby="help-page-title">
      <header className="page-header">
        <h1 id="help-page-title" className="page-title">
          Help
        </h1>
        <p className="page-subtitle">
          Offline reference for folders, practice sessions, keyboard shortcuts, analytics, and data
          safety. Press F1 anytime to open this page.
        </p>
      </header>

      <div className="help-layout">
        <nav className="help-toc" aria-label="Help contents">
          <div className="help-toc-title">On this page</div>
          <ul className="help-toc-list">
            {HELP_SECTIONS.map((section) => (
              <li key={section.id}>
                <a className="help-toc-link" href={`#${section.id}`}>
                  {section.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="help-content">
          <section id="help-getting-started" className="help-section" aria-labelledby="h-gs">
            <h2 id="h-gs" className="help-section-title">
              Getting started
            </h2>
            <p>
              On first launch, choose your existing Codeforces solutions folder (your workspace).
              Codeforces Companion reads your folder structure without editing your solution files.
            </p>
            <h3 className="help-subheading">Tracked rating folders</h3>
            <p>
              Tracked rating folders are strictly <code>r_800</code> through <code>r_3500</code> in
              steps of 100 (lowercase <code>r_</code>, no leading zeros, no extra suffix or spaces).
              Every other folder name — including <code>edu</code>, <code>reports</code>,{' '}
              <code>.git</code>, <code>node_modules</code>, and names like <code>r_850</code> or{' '}
              <code>R_800</code> — is ignored. Ignored <code>r_*</code> folders are listed in
              Onboarding and Settings &gt; Workspace, and appear in a dismissible notice on the
              Dashboard.
            </p>
            <h3 className="help-subheading">Status subfolders</h3>
            <ul className="help-list">
              <li>
                <strong>Rating root</strong> (for example <code>r_1200/1367b.py</code>):{' '}
                <strong>Solved</strong>
              </li>
              <li>
                <code>todo/</code>: <strong>Todo</strong>
              </li>
              <li>
                <code>attempted/</code>: <strong>Attempted</strong>
              </li>
              <li>
                <code>later/</code>: <strong>Later</strong>
              </li>
            </ul>
            <h3 className="help-subheading">Import review</h3>
            <p>
              Before saving your workspace problems into the local database, Import review groups
              scanned files by folder and suggests statuses matching where each file already lives.
              Nothing is moved or modified during import. Duplicate problem keys are flagged and
              skipped until you resolve them.
            </p>
          </section>

          <section id="help-screens" className="help-section" aria-labelledby="h-screens">
            <h2 id="h-screens" className="help-section-title">
              Screens overview
            </h2>
            <ul className="help-list">
              <li>
                <strong>Dashboard:</strong> Today&apos;s summary, current and longest streaks, any
                unfinished or recovered session banner, &ldquo;Pick up where you left off&rdquo;
                attempted problems, and quick rating chips to jump into Practice.
              </li>
              <li>
                <strong>Practice:</strong> Build a queue by rating or status, add problems by ID or
                cached catalogue search, run a timed session, record outcomes, and manage pause,
                resume, or recovery review.
              </li>
              <li>
                <strong>Problems:</strong> Browse, search, and filter all tracked problems, add a
                new Todo problem by ID, and classify or move a problem after confirming the exact
                source and destination paths.
              </li>
              <li>
                <strong>Review:</strong> Reconcile changes detected on disk (new files, moved or
                missing files, returning files, and conflicts) plus optional Codeforces sync
                suggestions.
              </li>
              <li>
                <strong>Analytics:</strong> Next-move guidance, tracked success rate, 26-week
                consistency heatmap, streaks, rematches, rating bands, milestones, personal records,
                and Codeforces contest rating history when linked.
              </li>
              <li>
                <strong>Reports:</strong> View daily Markdown reports generated from your sessions,
                write a daily reflection (up to 10,000 characters), open the report file, or rebuild
                reports.
              </li>
              <li>
                <strong>Settings:</strong> Workspace folder, theme (System, Light, Dark), Practice
                preferences (tags visibility, overlay pin, opacity, global pause shortcut),
                Codeforces API sync, Reports folder, read-only Git status and commit message helper,
                Updates, and Storage and data (backups, snapshots, integrity check, export, delete
                all app data).
              </li>
            </ul>
          </section>

          <section id="help-practice-session" className="help-section" aria-labelledby="h-prac">
            <h2 id="h-prac" className="help-section-title">
              Practice session step by step
            </h2>
            <ol className="help-list">
              <li>
                <strong>Build a queue:</strong> Pick problems from the Practice builder, filter by
                rating or status, or add by Codeforces ID (checked locally against the cached
                catalogue if synced).
              </li>
              <li>
                <strong>Start the session:</strong> Press Start. Only one unfinished session can
                exist at a time. When a Todo problem with no local file becomes the active problem,
                the app creates an <strong>empty</strong> <code>id.py</code> file inside{' '}
                <code>r_&lt;rating&gt;/todo/</code> without writing any template or code.
              </li>
              <li>
                <strong>Timer:</strong> The main process records active time in SQLite segments and
                sends a heartbeat every 15 seconds. If the app closes or the computer sleeps for
                more than 60 seconds, the session pauses at the last recorded heartbeat and asks
                whether to resume, review segments, or end.
              </li>
              <li>
                <strong>Record outcomes:</strong> Mark the active problem as <strong>Solved</strong>
                , <strong>Attempted</strong>, <strong>Later</strong>, or <strong>Skip</strong>. If a
                local file needs to move to a new folder, a confirmation dialog shows the exact
                source and destination paths first. <strong>Skip</strong> leaves the status and file
                unchanged.
              </li>
              <li>
                <strong>Pause and resume:</strong> Pause from the Practice screen, the floating
                overlay context menu, or the global pause shortcut (default <code>Ctrl+Alt+P</code>
                ).
              </li>
              <li>
                <strong>End:</strong> Click Finish session to review the summary and end the
                session. Daily reports update automatically in the background when enabled.
              </li>
            </ol>
            <p className="help-note">
              <strong>What never gets written:</strong> The app never writes templates or edits your
              solution code, never deletes your solution files, and never submits anything to
              Codeforces.
            </p>
          </section>

          <section id="help-shortcuts" className="help-section" aria-labelledby="h-shortcuts">
            <h2 id="h-shortcuts" className="help-section-title">
              Keyboard shortcuts
            </h2>
            <p>
              Single-letter Practice shortcuts are ignored while typing in inputs, text areas, or
              selects, when modifier keys are held, or while a dialog is open.
            </p>
            <div className="help-table-wrap">
              <table className="help-table">
                <thead>
                  <tr>
                    <th scope="col">Keys</th>
                    <th scope="col">Action</th>
                    <th scope="col">Where</th>
                  </tr>
                </thead>
                <tbody>
                  {KEYBOARD_SHORTCUTS.map((shortcut) => (
                    <tr key={shortcut.id}>
                      <td>
                        <kbd className="help-kbd">{shortcut.keys}</kbd>
                      </td>
                      <td>{shortcut.description}</td>
                      <td>{shortcut.screen}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section id="help-analytics" className="help-section" aria-labelledby="h-analytics">
            <h2 id="h-analytics" className="help-section-title">
              Analytics
            </h2>
            <h3 className="help-subheading">Next-move line rules</h3>
            <p>
              The next-move line evaluates these rules in order using tracked session outcomes (
              <code>solved</code> and <code>attempted</code> only; imported problems are excluded):
            </p>
            <ol className="help-list">
              <li>A paused practice session is waiting to be resumed or ended.</li>
              <li>
                Waiting attempted problems: <strong>5 or more</strong> attempted problems, or the
                oldest attempted problem is <strong>7 or more days</strong> old.
              </li>
              <li>
                Ready for the next band: in the folder-rating band with the most tracked outcomes in
                the last <strong>30 days</strong>, at least <strong>10</strong> tracked outcomes and
                at least <strong>8 of the last 10</strong> solved.
              </li>
              <li>
                Rough patch: in the last <strong>30 days</strong>, <strong>2 or fewer</strong> of
                the last <strong>8</strong> tracked outcomes in a band were solved.
              </li>
              <li>
                Weak tag (all-time tracked outcomes): at least <strong>5</strong> attempts and a
                solve rate of <strong>30% or lower</strong>.
              </li>
              <li>Nothing logged today (neutral reminder).</li>
              <li>New user with no tracked history yet.</li>
            </ol>
            <h3 className="help-subheading">Streaks and rematches</h3>
            <ul className="help-list">
              <li>
                <strong>Streaks:</strong> Count consecutive local dates with at least one recorded{' '}
                <code>solved</code> or <code>attempted</code> outcome in a practice session.
              </li>
              <li>
                <strong>Rematches won:</strong> Count problems that moved from attempted to solved.
                Imported attempted problems are included in the total count, but excluded from the
                median-days figure unless a non-import attempt timestamp exists.
              </li>
              <li>
                <strong>Rating bands:</strong> Grouped strictly by valid folder rating (
                <code>r_800</code> to <code>r_3500</code>). Codeforces contest rating is shown
                separately and never mixed with problem ratings.
              </li>
              <li>
                <strong>Heatmap:</strong> Shows the last 26 weeks starting on Monday.
              </li>
            </ul>
            <h3 className="help-subheading">What &ldquo;not enough data yet&rdquo; means</h3>
            <p>
              Certain metrics stay hidden until there is enough tracked history to be meaningful:
              success rate requires at least <strong>10</strong> tracked outcomes, &ldquo;Then vs
              Now&rdquo; requires at least <strong>60 days</strong> of tracked history (two
              non-overlapping 30-day windows with at least <strong>3</strong> solves each), and
              per-band average time requires at least <strong>3</strong> timed solves in that band.
            </p>
          </section>

          <section id="help-data-safety" className="help-section" aria-labelledby="h-safety">
            <h2 id="h-safety" className="help-section-title">
              Data and safety
            </h2>
            <ul className="help-list">
              <li>
                <strong>Your files stay safe:</strong> Codeforces Companion never edits solution
                code, never submits to Codeforces, and never moves files without your confirmation.
              </li>
              <li>
                <strong>Where app data lives:</strong> Databases, automatic safety snapshots,
                settings, and logs live in <code>%APPDATA%\codeforces-companion</code> — never
                inside your solutions repository.
              </li>
              <li>
                <strong>Manual backups:</strong> Saved to{' '}
                <code>Documents\Codeforces Companion Backups</code> as SQLite files verified with an
                integrity check. They are never automatically pruned and never removed by Delete all
                app data.
              </li>
              <li>
                <strong>Automatic safety copies (snapshots):</strong> Stored inside app data (
                <code>workspace-dbs\snapshots</code>). The app keeps the last 5 snapshots plus 1 per
                day for 7 days, and takes a safety snapshot before migrations, restores, and
                updates.
              </li>
              <li>
                <strong>Delete all app data:</strong> Available in Settings &gt; Storage and data.
                Requires typing <code>DELETE</code> and offers to save a backup to Documents first
                (checked by default). It deletes only app-owned files in app data, never your
                solutions workspace or Documents backups.
              </li>
              <li>
                <strong>Uninstaller:</strong> When uninstalling manually (not during updates or
                silent uninstalls), the installer asks &ldquo;Also delete Codeforces Companion
                data?&rdquo; Choosing Yes removes only <code>%APPDATA%\codeforces-companion</code>{' '}
                and <code>%LOCALAPPDATA%\codeforces-companion-updater</code>.
              </li>
            </ul>
          </section>

          <section id="help-reminders" className="help-section" aria-labelledby="h-reminders">
            <h2 id="h-reminders" className="help-section-title">
              Reminders
            </h2>
            <p>
              Enable an optional daily practice reminder in <strong>Settings &gt; Reminders</strong>
              . It is off by default and uses a neutral, low-pressure message.
            </p>
            <ul className="help-list">
              <li>
                <strong>Runs only while open:</strong> The reminder checks once a minute and after
                waking from sleep, only while Codeforces Companion is open or minimized. The app
                does not start with Windows, does not run in the background, and does not add a tray
                icon.
              </li>
              <li>
                <strong>Grace window:</strong> A reminder fires at most once per local date, only
                within 15 minutes after the set time. If you open the app later than that, it skips
                today instead of firing late.
              </li>
              <li>
                <strong>Skip if already practised today:</strong> On by default. Reuses the same
                tracked outcome and active practice time check shown on the Dashboard.
              </li>
              <li>
                <strong>Clicking a notification:</strong> Brings Codeforces Companion to the front
                on the Dashboard.
              </li>
            </ul>
          </section>

          <section id="help-updates" className="help-section" aria-labelledby="h-updates">
            <h2 id="h-updates" className="help-section-title">
              Updates
            </h2>
            <p>
              Manage updates in <strong>Settings &gt; Updates</strong>. Updates come from GitHub
              Releases and work in the installed app only.
            </p>
            <ul className="help-list">
              <li>
                Automatic startup checks run at most once every 24 hours (on by default) and fail
                silently when offline.
              </li>
              <li>
                Nothing downloads or installs automatically. Use <strong>Download</strong> and then{' '}
                <strong>Restart to install</strong> when you are ready.
              </li>
              <li>
                Installing refuses to run while a practice session is active or paused for recovery.
              </li>
              <li>
                Before restarting to install, the app creates a <strong>pre-update</strong> database
                snapshot, flushes settings and closes the database cleanly, and then launches the
                updater.
              </li>
            </ul>
          </section>

          <section id="help-troubleshooting" className="help-section" aria-labelledby="h-faq">
            <h2 id="h-faq" className="help-section-title">
              Troubleshooting and FAQ
            </h2>
            <ul className="help-list">
              <li>
                <strong>OneDrive notice:</strong> Cloud-synced folders can briefly lock files, turn
                files into online-only placeholders, or disturb <code>.git</code> folders. Consider
                moving your workspace outside OneDrive or marking it &ldquo;Always keep on this
                device.&rdquo; Your app database always stays in app data.
              </li>
              <li>
                <strong>Ignored folders:</strong> Only <code>r_800</code> through{' '}
                <code>r_3500</code> in steps of 100 are tracked. To start tracking a file inside an
                ignored folder like <code>r_850</code>, rename or move the folder to a valid name
                and accept the change in Review.
              </li>
              <li>
                <strong>&ldquo;Problem not found in cached list&rdquo;:</strong> Add-by-ID checks
                your local cached catalogue without making network calls. Sync the catalogue in
                Settings &gt; Codeforces API if you want lookup metadata, or choose{' '}
                <strong>Add anyway</strong> to add it as a Todo problem.
              </li>
              <li>
                <strong>I did not get a reminder:</strong> Reminders only appear while Codeforces
                Companion is open or minimized (it does not run after you close the window or start
                with Windows). Also check Windows <strong>Focus Assist</strong> or{' '}
                <strong>Do Not Disturb</strong>, and make sure notifications are allowed for
                Codeforces Companion in{' '}
                <strong>Windows Settings &gt; System &gt; Notifications</strong>. You can test
                delivery anytime with <strong>Send test notification</strong> in Settings &gt;
                Reminders.
              </li>
              <li>
                <strong>Where is the log file?</strong> Diagnostic logs live at{' '}
                <code>%APPDATA%\codeforces-companion\logs\companion.log</code>. Old rotated log
                files are pruned after 14 days; <code>companion.log</code> is never deleted by
                pruning.
              </li>
              <li>
                <strong>Report an issue:</strong> Open an issue on GitHub at{' '}
                <code className="help-selectable">{ISSUES_URL}</code>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </section>
  )
}
