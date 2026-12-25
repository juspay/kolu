/**
 * Tip registry — pure data, no SolidJS imports.
 * All tip IDs and text builders live here for easy maintenance.
 * Optional `doc` links a tip to a product-docs page via DocLink.
 */

import { posturedActionLabel } from "../canvas/useViewPosture";
import { ACTIONS } from "../input/actions";
import { formatKeybind } from "../input/keyboard";
import type { DocSlug } from "../ui/DocLink";

export type TipId = string;

export interface Tip {
  id: TipId;
  text: string;
  /** Optional product-docs slug — TipBanner renders a trailing "Docs →" link. */
  doc?: DocSlug;
}

export const CONTEXTUAL_TIPS = {
  /** The moment the dock has two sections — the first case where dragging makes a
   *  difference. Shown as a banner when the tree gains a second section. */
  dockRearrange: {
    id: "dock-rearrange",
    text: "Drag a repo's header to move the whole section; drag a branch cluster by any of its rows inside the repo. Your arrangement is sticky, per host, and never moves what you didn't drag",
    doc: "dock",
  },
  /** The moment the host strip holds two REMOTE tabs — the first case where
   *  dragging one changes anything (one remote beside the pinned local tab has
   *  nowhere to go). */
  hostRearrange: {
    id: "host-rearrange",
    text: "Drag a host tab to re-order the strip. Your arrangement is saved on the server, so every browser and device shows it; the local tab stays pinned first",
    doc: "remote-hosts",
  },
  /** The moment a repo card holds two live rows — the first case where nesting
   *  one under the other is a thing you could want. */
  dockRehome: {
    id: "dock-rehome",
    text: "Drag a row's grip onto another row to nest it there as a split, or onto the repo header to give it its own tile back",
    doc: "dock",
  },
  /** The first time a tile shows its agents chip — the moment to say where the
   *  setting that put the agents there lives. */
  agents: {
    id: "agents",
    text: "New terminals start with AI coding agents ready to use — add a profile in Settings → Agents",
    doc: "agents",
  },
  themeFromPalette: {
    id: "theme-palette",
    text: `Tip: ${formatKeybind(ACTIONS.commandPalette.keybind)} → Theme for quick switching`,
    doc: "theming",
  },
  worktree: {
    id: "worktree",
    text: `${formatKeybind(ACTIONS.commandPalette.keybind)} → New terminal → worktree for parallel sessions`,
  },
  themeSwitch: {
    id: "theme-switch",
    text: `Tip: ${formatKeybind(ACTIONS.shuffleTheme.keybind)} cycles through terminal themes`,
    doc: "theming",
  },
  sleepTerminal: {
    id: "sleep-terminal",
    text: "Sleep (☾) pauses a terminal and its splits — their agents and PTYs are released; Wake resumes each conversation right where it left off",
    doc: "sessions",
  },
  restartTerminal: {
    id: "restart-terminal",
    text: "Restart (↻) gives a terminal and its splits a fresh shell in place — same tile, folder and theme, current agents; with an agent live, the first click asks",
    doc: "tiles",
  },
  /** The first time the conversation draws a line about an agent it started —
   *  the moment to say that line can be opened without leaving the chat. */
  conductorLook: {
    id: "conductor-look",
    text: "An agent the Conductor started gets a status line in the chat — press Look on it to watch its screen live in a window over the chat, and take it over from there",
    doc: "conductor",
  },
  /** The first time a work's card shows a terminal's icon — the moment to say
   *  the icon is a press, and opens the terminal live. */
  workLook: {
    id: "work-look",
    text: "Press a terminal's icon on a work's card to look at that terminal live, without opening the work",
    doc: "work-card",
  },
  /** The first time a conversation OFFERS steering — the only moment the
   *  chord is true, and the moment a person is about to type into a turn that
   *  is already running. */
  conductorSteer: {
    id: "conductor-steer",
    text: "While the Conductor is working, Alt+Enter (⌥⏎) puts your words INTO the running turn instead of queueing them behind it — it reads them at its next step. Enter still queues, and Alt+Enter where steering is not offered simply sends, so a message is never lost",
    doc: "conductor",
  },
  /** The first time the Conductor proposes something to remember. */
  conductorMemory: {
    id: "conductor-memory",
    text: "The Conductor only proposes what to remember: nothing is kept until you press Remember. Everything it remembers is in the ⋯ menu's Memory, where you can edit, delete, export and import it",
    doc: "conductor-memory",
  },
} as const satisfies Record<string, Tip>;

export const AMBIENT_TIPS: readonly Tip[] = [
  {
    id: "amb-sub",
    text: `${formatKeybind(ACTIONS.toggleSubPanel.keybind)} splits your terminal into a bottom pane`,
  },
  {
    id: "amb-conductor",
    text: `${formatKeybind(ACTIONS.toggleConductor.keybind)} opens the conductor — one conversation, across every host, that creates terminals, briefs the agents in them, watches them and answers their questions; its ◆ entry sits at the end of the tab row, and a tool card's "open tile" takes you to the terminal it names, wherever it lives`,
    doc: "conductor",
  },
  {
    id: "amb-conductor-attach",
    text: "Paste a screenshot or drop a file into the conductor's composer and it rides along with your message — the agent sees the picture, not your description of it",
    doc: "conductor",
  },
  {
    id: "amb-conductor-mention-work",
    text: "Type @ in the conductor to name a piece of work, not only a terminal — the works needing you come first, and the message you send carries that work's chip",
    doc: "conductor",
  },
  {
    id: "amb-conductor-away",
    text: "Press Away in the conductor's header before you leave and pick how long you will be gone: it decides the questions it can — each one recorded on the work with its reason and listed under Decided for you — and holds the ones only you may answer. It turns itself off when that time runs out, or when you press it, and writes you one summary of both",
    doc: "conductor-away",
  },
  {
    id: "amb-host-map",
    text: `Set KOLU_PADI_HOST=localhost,you@box to work across machines — a host strip appears in the top bar; click a host to switch the whole canvas to it live (no reload), each tab carrying that machine's whole attention summary, and ${formatKeybind(ACTIONS.openHostSwitcher.keybind)} then Enter hops back to the machine you came from`,
    doc: "remote-hosts",
  },
  {
    id: "amb-agents-host-mark",
    text: "Click the agent-distro mark on a host tab for that machine's agents: the profiles and build its new terminals get, when it last updated, and — if a delivery or an update failed (a warning dot on the mark) — the cause, the fix on that machine, and a check to try again",
    doc: "agents",
  },
  {
    id: "amb-attention-jump",
    text: "A violet count means terminals are blocked on you — click it to jump straight to one, and again to walk the rest. Rust counts what is working; amber counts what finished while you were away",
    doc: "notifications",
  },
  {
    id: "amb-program-status",
    text: "Any program can say how it is doing: a build or a deploy that sends a Program Status report (OSC 7501) gets its state, progress and own line on its dock row, and calls you when it is blocked, fails or finishes",
    doc: "program-status",
  },
  {
    id: "amb-program-notifications",
    text: "A long command can call you back: end it with `; printf '\\a'` and kolu chimes and marks the terminal unread when you are elsewhere. Programs that send OSC 9, 99 or 777 notifications get their words in the popup",
    doc: "notifications",
  },
  {
    id: "amb-workspace-switcher-shortcut",
    text: `${formatKeybind(ACTIONS.openWorkspaceSwitcher.keybind)} opens Terminals (browse by host or type to search all); ${formatKeybind(ACTIONS.commandPalette.keybind)} at root finds the same terminals by name`,
  },
  {
    id: "amb-palette-finds-everything",
    text: `${formatKeybind(ACTIONS.commandPalette.keybind)} finds terminals and hosts too — type a branch, repo, or machine name without opening a separate switcher`,
    doc: "switcher",
  },
  {
    id: "amb-visit-recency",
    text: `${formatKeybind(ACTIONS.commandPalette.keybind)} then Enter jumps to the previous terminal (Recent hides the one you're in) — works across hosts too`,
    doc: "switcher",
  },
  {
    id: "amb-mru",
    text: `${formatKeybind(ACTIONS.cycleTerminalMru.keybind)} cycles terminals in most-recently-used order (same trail as Recent, this host only; survives reload)`,
  },
  {
    // Replaces the old "searches terminal output" tip (id `amb-search`), which
    // is misleading now that the chord is terminal-scoped. New id so users who
    // already saw the old one still get the corrected copy.
    id: "amb-codetab-find",
    text: `${formatKeybind(ACTIONS.findInTerminal.keybind)} searches the terminal; outside one — the Code tab, a preview, a panel — it hands off to your browser's own find-in-page`,
    doc: "code-tab",
  },
  {
    id: "amb-inspector-ports",
    text: "Ports and printed localhost URLs open through a door when the browser can't reach them — click a port in the Inspector, or a localhost link the agent printed, and kolu forwards then opens (⌘/Ctrl-click opens the raw URL)",
    doc: "remote-hosts",
  },
  {
    id: "amb-inspector-ports-detached",
    text: 'A server that detached from its terminal still shows up — the Inspector\'s Ports lists it under that terminal when the terminal printed its URL, and every other server on the host is one click away under "elsewhere on this host"',
    doc: "right-panel",
  },
  {
    id: "amb-shuffle-theme",
    text: `${formatKeybind(ACTIONS.shuffleTheme.keybind)} shuffles the terminal color theme`,
    doc: "theming",
  },
  {
    id: "amb-screenshot",
    text: `${formatKeybind(ACTIONS.screenshotTerminal.keybind)} copies a PNG screenshot of the active terminal to your clipboard`,
    doc: "power-features",
  },
  {
    id: "amb-export-session",
    text: `${formatKeybind(ACTIONS.commandPalette.keybind)} → "Export agent session as HTML" saves the active Claude/Codex/OpenCode/Grok/Pi/Oh My Pi/Antigravity CLI transcript as a chat log, a full transcript, or both`,
    doc: "power-features",
  },
  {
    id: "amb-inspector",
    text: `${formatKeybind(ACTIONS.toggleRightPanel.keybind)} toggles the right panel — the Code browser plus an Inspector tab with full terminal context`,
    doc: "right-panel",
  },
  {
    // Replaces the per-card copy (same id kept the old text; new id so users
    // who saw the six-box description get the picker-widget one).
    id: "amb-inspector-attach-picker",
    text: "The Inspector's Attach section is a picker: choose a pane and a verb (attach / snapshot / send) to copy the one `kaval-tui` command — drive (and even prompt) any pane from any shell",
    doc: "right-panel",
  },
  {
    id: "amb-inspector-status",
    text: "The Inspector leads with the agent's status card — state, task, and context size at a glance; green CI folds into a rollup chip and the check list auto-expands only when something fails or is still running",
    doc: "right-panel",
  },
  {
    id: "amb-inspector-compose",
    text: "The Inspector tab's Compose box lets you draft a multiline prompt and send it into the active terminal (⌘/Ctrl+Enter) — it lands in the agent's input box for you to review and submit, and each terminal keeps its own draft across reloads",
    doc: "right-panel",
  },
  {
    id: "amb-inspector-follows-focus",
    text: "The right panel follows the pane you click into — split a terminal into another repo and the Inspector and Code tab switch to that pane's own, while each pane remembers its own tab and file",
    doc: "right-panel",
  },
  {
    id: "amb-canvas-zoom",
    text: "Pinch or Ctrl+scroll to zoom the canvas. Two-finger scroll to pan.",
    doc: "canvas",
  },
  {
    id: "amb-canvas-hand",
    text: "Middle-click and drag to pan the canvas freely in any direction",
    doc: "canvas",
  },
  {
    id: "amb-canvas-shift-pan",
    text: "Hold Shift and drag (or scroll) to pan the canvas — even over a terminal tile",
    doc: "canvas",
  },
  {
    id: "amb-tile-maximize",
    text: "Double-click a tile's title bar to maximize it to the viewport. Double-click again to restore.",
    doc: "tiles",
  },
  {
    id: "amb-canvas-dblclick-create",
    text: "Double-click an empty spot on the canvas to open the New terminal menu — no need to reach for the dock's + or a shortcut",
    doc: "canvas",
  },
  {
    id: "amb-chrome-maximize",
    text: `${formatKeybind(ACTIONS.toggleCanvasPosture.keybind)} (or the ▢ maximized segment in the header's mode control, or ${formatKeybind(ACTIONS.commandPalette.keybind)} → "${posturedActionLabel("tiled")}" / "${posturedActionLabel("maximized")}") switches between the tiled canvas and maximized mode.`,
    doc: "canvas",
  },
  {
    id: "amb-pwa-install",
    text: "Install kolu as a native app from your browser menu — unlocks ⌘T, ⌃Tab and friends",
    doc: "install-pwa",
  },
  {
    id: "amb-welcome",
    text: `${formatKeybind(ACTIONS.commandPalette.keybind)} → "Tutorial" reopens the welcome anytime — pin kolu as an app, reach it remotely, run agents`,
  },
  {
    id: "amb-file-ref-link",
    text: "Click a `packages/foo/bar.ts:42` path in any terminal to open it in the right panel at that line",
    doc: "code-tab",
  },
  {
    id: "amb-folder-ref-link",
    text: "Click a folder path like `packages/client/` in a terminal to reveal it in the Code tab's file tree",
    doc: "code-tab",
  },
  {
    id: "amb-minimap-window",
    text: "Click the `All` chip in the minimap's zoom bar to pick an activity window (4h/12h/24h/48h) — older tiles collapse to small ghost markers so attention stays on what's still in play",
    doc: "canvas",
  },
  {
    id: "amb-dock-numbers",
    text: `${formatKeybind(ACTIONS.switchTo1.keybind)}…9 jump straight to dock rows 1-9 — the dock is ordered by repo → branch → when you made it and never reshuffles itself, so those numbers stay put and are worth learning`,
    doc: "dock",
  },
  {
    id: "amb-dock-sleeping",
    text: "The dock's Filters row has two chips: the activity window (hides stale terminals) and a ☾ chip that hides sleeping ones — click ☾ when you want the dock to show only what's awake",
    doc: "dock",
  },
  {
    id: "amb-terminal-intent",
    text: `Click the annotation slot in a tile's title bar (or ${formatKeybind(ACTIONS.commandPalette.keybind)} → "Edit intent") to attach a note — line 1 supplants the branch name in dock/switcher; the rest renders as markdown`,
  },
  {
    id: "amb-comments-on-files",
    text: "Select any text in the Code tab (file browse, branch diff, or HTML artifact) to drop a `+ Comment` — your queue copies to the clipboard as Markdown for the agent",
    doc: "code-tab",
  },
  {
    id: "amb-markdown-preview",
    text: "Open a `.md` file in the Code tab's browse mode to read it rendered — flip the Source ⇄ Rendered toggle in the file header to see the raw Markdown",
    doc: "code-tab",
  },
  {
    id: "amb-code-tab-back-forward",
    text: "The Code tab is a browser — follow a link or jump between files, then use the ◀ ▶ buttons, Alt+←/→, or your mouse's back/forward buttons to retrace everywhere you've been",
    doc: "code-tab",
  },
  {
    id: "amb-code-tab-download",
    text: "Right-click a file in the Code tab's tree to download it — the save uses the file's own name",
    doc: "code-tab",
  },
  {
    id: "amb-code-tab-show-ignored",
    text: "The eye toggle in the Code tab's All-files toolbar reveals gitignored files as dimmed rows — a fully-ignored folder arrives as one collapsed entry, and expanding it reads that level from disk, so you can walk into node_modules a click at a time",
    doc: "code-tab",
  },
  {
    id: "amb-state-backups",
    text: `Your state is snapshotted at every boot — if a saved session or setting ever gets eaten, ${formatKeybind(ACTIONS.commandPalette.keybind)} → Restore state from backup brings it back`,
    doc: "troubleshooting",
  },
];
