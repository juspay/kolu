@recompute
Feature: What the screen recomputes for everyday acts
  Things a person does all day, each on a board of twelve terminals, run with
  KOLU_E2E_RECOMPUTE=1 so the harness records what Solid recomputed during
  every step (packages/tests/README.md, "Recompute tally"). A scenario asserts
  only that its act landed: the numbers are read from reports/recompute.ndjson
  and nothing here judges them.

  Left out of the default run; KOLU_E2E_RECOMPUTE=1 admits it. Run one scenario
  at a time, on one worker.

  One more act, a Conductor reply streaming in, is the scenario "The
  transcript follows the conversation, and lets go when you read" in
  conductor.feature, run with the same flag.

  Background:
    Given the terminal is ready
    And I create a terminal
    And I create a terminal
    And I create a terminal
    And I create a terminal
    And I create a terminal
    And I create a terminal
    And I create a terminal
    And I create a terminal
    And I create a terminal
    And I create a terminal
    And I create a terminal
    Then there should be 12 canvas tiles
    And I wait for all terminals to settle
    # The arrangement's tail (late metadata, the last fits) lands in this rest,
    # so it is recorded against the rest and not against the act.
    And nothing happens for 2 seconds

  Scenario: Idle
    When nothing happens for 10 seconds
    Then there should be 12 canvas tiles

  Scenario: Typing
    # Forty characters, a shell comment, no Enter.
    When I type "#recompute-tally-forty-keys-typed-singly" into the active terminal one key at a time
    Then the active terminal should show "#recompute-tally-forty-keys-typed-singly"

  Scenario: Output burst
    When I start "seq 1 3000"
    Then the active terminal should print the line "3000"

  Scenario: Switching
    When I press Control+Tab 12 times
    Then the active terminal should have changed 12 times

  Scenario: Pan and zoom
    When I scroll the wheel over the canvas background 20 times
    And I zoom the canvas in 5 times
    Then the canvas zoom level should have changed

  Scenario: Dragging a tile
    # Twelve tiles open as a cascade that runs off the top left of the window,
    # so tile 2 is picked from the dock first, which brings it into view; and
    # the note is a read the Then compares with. The drag is the act.
    Given I click dock row 2
    And I save canvas tile 2 position
    When I drag the title bar of canvas tile 2 by x=120 y=0
    Then canvas tile 2 position should have changed

  Scenario: Palette
    # One step per key, so each key's own count is on its own line: the first
    # key of a query matches the most rows.
    When I open the command palette
    And I type "t" into the palette one key at a time
    And I type "e" into the palette one key at a time
    And I type "r" into the palette one key at a time
    And I type "m" into the palette one key at a time
    And I press Escape
    Then the command palette should not be visible
    # A second open in the same page, which is what a person does all day. The
    # first open also pays for what a page builds once.
    When I open the command palette
    Then the command palette should be visible
    When I press Escape
    Then the command palette should not be visible

  Scenario: An agent changing state
    When a Claude Code session is mocked with state "thinking"
    And the Claude Code session state changes to "waiting"
    Then the tile chrome should show an agent indicator with state "waiting"
    When the Claude Code session state changes to "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"
    When the Claude Code session state changes to "waiting"
    Then the tile chrome should show an agent indicator with state "waiting"
    When the Claude Code session state changes to "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"
    When the Claude Code session state changes to "waiting"
    Then the tile chrome should show an agent indicator with state "waiting"
    When the Claude Code session state changes to "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"

  Scenario: Focus between two panes of one repository
    # Two of the twelve terminals sit in one git repository and the Code tab is
    # on All. Building that is recorded against the steps that build it; the
    # act is focus moving to the other pane and back.
    Given I run "rm -rf /tmp/kolu-recompute-repo && git init /tmp/kolu-recompute-repo && cd /tmp/kolu-recompute-repo"
    And I run "mkdir -p src && printf 'aaa\n' > a.txt && printf 'x\n' > src/b.ts && git add . && git commit -m init"
    And I click dock row 11
    And I run "cd /tmp/kolu-recompute-repo"
    And I press the toggle inspector shortcut
    And the right panel should be visible
    And I click the Code tab
    And I click the Code tab mode "browse"
    And the file browser should show a file "a.txt"
    And nothing happens for 2 seconds
    When I click dock row 12
    And I click dock row 11
    Then the file browser should show a file "a.txt"
