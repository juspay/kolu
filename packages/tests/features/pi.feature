@pi-mock
Feature: Pi status detection
  When the pi coding agent (`pi`) is running in a terminal, the canvas tile
  chrome shows its current state (thinking, tool use, awaiting you, waiting).

  Requires KOLU_PI_DIR to point at a test-controlled directory and a fake
  `pi` binary (bash copy) so the foreground-basename check passes without a
  real pi install. Both are seeded by hooks.ts.

  Background:
    Given the terminal is ready

  Scenario: Tile chrome lights up for a Pi session and follows a live state transition
    When a Pi session is mocked with state "thinking"
    Then the tile chrome should show a Pi indicator with state "thinking"
    When the Pi session state changes to "tool_use"
    Then the tile chrome should follow the Pi state change to "tool_use" without nudging
    When the Pi session state changes to "waiting"
    Then the tile chrome should follow the Pi state change to "waiting" without nudging
    And there should be no page errors

  # Real pi writes its session file at launch, but the preexec hint fires
  # BEFORE the file exists, so the first reconcile ladder (0/75/300/1000ms)
  # already ran empty. Detection then depends entirely on the sessions-tree
  # externalChanges watcher firing when the file appears — a dead tree watcher
  # leaves the tile dark until the user types again. The happy-path scenario
  # writes the file inside the ladder window and so cannot catch that.
  Scenario: Tile chrome lights up when the session file lands after the reconcile ladder
    When a Pi process is running with no session file yet
    And 1500 ms elapse past the command-run reconcile window
    And a session file is written for the running Pi process with state "thinking"
    Then the tile chrome should show a Pi indicator with state "thinking"
    And there should be no page errors

  Scenario: A prompt pi reports shows as awaiting you, and its next report brings the turn back
    # pi's permission gates and questions are TUI dialogs that never reach its
    # transcript. pi says it is blocked in a status report (OSC 7501), after
    # asking whether the terminal takes them.
    When a Pi session that reports its status is running with state "tool_use"
    Then the Pi process should have its status check answered
    And the tile chrome should show a Pi indicator with state "tool_use"
    When the running Pi process reports that it is blocked on the user
    Then the tile chrome should show a Pi indicator with state "awaiting_user"
    When the running Pi process reports that it is working
    Then the tile chrome should follow the Pi state change to "tool_use" without nudging
    And there should be no page errors
