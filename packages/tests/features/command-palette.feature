Feature: Command Palette
  Searchable command palette accessible via Cmd/Ctrl+K.

  Background:
    Given the terminal is ready

  Scenario: Open and close with keyboard
    When I open the command palette
    Then the command palette should be visible
    When I press Escape
    Then the command palette should not be visible
    And there should be no page errors

  Scenario: Toggle with Cmd/Ctrl+K
    When I open the command palette
    Then the command palette should be visible
    When I open the command palette
    Then the command palette should not be visible
    And there should be no page errors

  Scenario: Close by clicking outside
    When I open the command palette
    Then the command palette should be visible
    When I click outside the command palette
    Then the command palette should not be visible
    And there should be no page errors

  Scenario: Filter commands by typing
    # "Set theme" is a flat-list drill-in group under Active Terminal —
    # typing in the palette narrows its children via the engine's
    # AND-token filter. Use a unique theme name to assert a single match.
    When I open the app
    And I create a terminal
    And I open the command palette
    And I select "Set theme" in the palette
    And I type "0x96f" in the palette
    Then the command palette should show 1 result
    And there should be no page errors

  Scenario: Switch terminal via command palette
    # Terminals auto-expands host groups — terminal rows are visible without
    # drilling into a host. Selecting one activates and closes.
    Given I run "echo palette-only-terminal"
    When I open the command palette
    And I select "Terminals" in the palette
    Then the workspace switcher panel should be visible
    When I click workspace switcher card 1
    Then the command palette should not be visible
    And the active terminal should show "palette-only-terminal"
    And there should be no page errors

  Scenario: Arrow key navigation
    When I open the app
    And I create a terminal
    And I create a terminal
    And I open the command palette
    Then palette item 1 should be selected
    When I press ArrowDown
    Then palette item 2 should be selected
    When I press ArrowUp
    Then palette item 1 should be selected
    And there should be no page errors

  Scenario: Ctrl+N/P navigation
    When I open the app
    And I create a terminal
    And I create a terminal
    And I open the command palette
    Then palette item 1 should be selected
    When I press Control+n
    Then palette item 2 should be selected
    When I press Control+p
    Then palette item 1 should be selected
    And there should be no page errors

  Scenario: Create terminal via command palette
    Given I note the workspace switcher entry count
    When I open the command palette
    And I select "New terminal" in the palette
    And I select "In current directory" in the palette
    Then the command palette should not be visible
    And the workspace switcher should have 1 more terminal entry
    And the terminal canvas should be visible
    And there should be no page errors

  Scenario: Tab cycles through results
    When I open the app
    And I create a terminal
    And I create a terminal
    And I open the command palette
    Then palette item 1 should be selected
    When I press Tab
    Then palette item 2 should be selected
    When I press Tab
    Then palette item 3 should be selected
    And there should be no page errors

  Scenario: Shift+Tab cycles backwards and wraps
    When I open the app
    And I create a terminal
    And I create a terminal
    And I open the command palette
    Then palette item 1 should be selected
    # Wrap to last
    When I press Shift+Tab
    Then the last palette item should be selected
    And there should be no page errors

  Scenario: Backspace drills out of nested group
    When I open the app
    And I create a terminal
    And I open the command palette
    And I select "Set theme" in the palette
    Then the palette breadcrumb should show "Set theme"
    When I press Backspace
    Then the palette breadcrumb should not be visible
    And there should be no page errors

  Scenario: Breadcrumb click navigates back to root
    When I open the app
    And I create a terminal
    And I open the command palette
    And I select "Set theme" in the palette
    Then the palette breadcrumb should show "Set theme"
    When I click breadcrumb "Commands" in the palette
    Then the palette breadcrumb should not be visible
    And there should be no page errors

  Scenario: Group commands show chevron indicator
    # "New terminal" is always at root regardless of focus state — it
    # makes a stable target for the chevron assertion.
    When I open the command palette
    Then palette item "New terminal" should have a chevron
    And there should be no page errors

  Scenario: Keyboard shortcut hints shown on commands
    When I open the command palette
    Then palette item "Keyboard shortcuts" should show shortcut "/"
    And there should be no page errors

  Scenario: Drilling into Terminals keeps focus on palette input
    # Selecting a group via Enter must leave focus in the palette
    # input so the user can immediately start typing (pierce search).
    # Previously the open-effect's focus call only ran on `open`
    # changing — in-palette drill-in skipped it.
    Given I run "echo focus-after-drill"
    When I open the command palette
    And I select "Terminals" in the palette
    Then the workspace switcher panel should be visible
    And the palette search input should be focused
    And there should be no page errors

  Scenario: Drilling into Set theme keeps focus on palette input
    # Same focus contract as body-group drill-ins: the group-kind sub-mode
    # must leave focus in the palette input.
    When I open the app
    And I create a terminal
    And I open the command palette
    And I select "Set theme" in the palette
    Then the palette breadcrumb should show "Set theme"
    And the palette search input should be focused
    And there should be no page errors

  Scenario: Terminal retains focus after palette command
    When I open the app
    And I create a terminal
    And I open the command palette
    And I select "Set theme" in the palette
    And I select "Dracula" in the palette
    Then the command palette should not be visible
    And the terminal should have keyboard focus
    And there should be no page errors

  Scenario: Open keyboard shortcuts via command palette
    When I open the command palette
    And I type "Keyboard" in the palette
    And I press Enter
    Then the shortcuts help should be visible
    And there should be no page errors

  Scenario: Ambient tip shown in palette footer on desktop
    When I open the command palette
    Then the palette tip should be visible
    And there should be no page errors

  @mobile
  Scenario: Tips suppressed on mobile
    When I open the command palette
    Then the command palette should be visible
    And no palette tip should be visible
    And there should be no page errors

  Scenario: Cmd/Ctrl+K does not leak to terminal
    Given I intercept oRPC sendInput calls
    When I open the command palette
    And I press Escape
    Then no sendInput call should contain "k"
    And there should be no page errors

  Scenario: Section headers group root commands
    # With a focused terminal, root items split into multiple sections —
    # Active Terminal, UI, Help — each rendered with a sticky uppercase
    # header. Typing keeps kind-level headers (Commands) for mixed search.
    # Debug lives as a drill-in group inside Help, not as its own section.
    When I open the app
    And I create a terminal
    And I open the command palette
    Then palette section header "Active Terminal" should be visible
    And palette section header "UI" should be visible
    And palette section header "Help" should be visible
    When I type "Set theme" in the palette
    Then palette section header "Commands" should be visible
    And there should be no page errors

  Scenario: Filtering shows kind tags on matched rows
    # Kind tags only when typing a cross-kind search — empty root relies on
    # section headers (Recent / Hosts / …) and must not paint term/host/cmd.
    When I open the app
    And I create a terminal
    And I open the command palette
    Then the command palette should not show kind tags
    When I type "Set theme" in the palette
    Then palette item "Set theme" should show section tag "cmd"
    And there should be no page errors

  Scenario: A shut palette keeps its list's size and scroll position
    # The palette's content stays in the page while it is shut. A list that
    # learns its position only from scroll events is right about a shut list
    # only if that list keeps its box: without one it reads scrollTop 0 and
    # a zero size, and no scroll event says so.
    #
    # The list is shut at its far end (Shift+Tab wraps the highlight to the
    # last row), so that reopening, which puts the highlight back on its
    # default row, has to scroll: a scroll made on reopen must be heard too.
    When I open the command palette
    Then the command palette should be visible
    When I watch the palette list's scroll position and size
    And I press Shift+Tab
    Then the last palette item should be selected
    And the palette list watcher should have heard where the list scrolled to
    When I press Escape
    Then the command palette should not be visible
    And the shut palette list should keep its size and scroll position
    When I open the command palette
    Then the command palette should be visible
    And reopening should have scrolled the palette list, and its watcher heard where to
    And the palette list should never have reported a height of 0
    And there should be no page errors

  Scenario: A shut palette cannot be focused, clicked or read out
    # A shut palette keeps its box, so nothing about its size keeps it out of
    # reach any more. It must still take no focus and no click, and a screen
    # reader must not be offered it. The open palette is the control for the
    # last: the same question finds one dialog there.
    When I open the command palette
    Then the command palette should be visible
    And the accessibility tree should hold 1 dialog
    When I watch the palette list's scroll position and size
    And I move the palette highlight down until the list scrolls
    And I press Escape
    Then the command palette should not be visible
    And focusing the shut palette's search input should leave focus outside the palette
    When I click where the middle of the palette list was
    Then the click should have landed under the palette, not in it
    And the command palette should not be visible
    And focus should be inside a terminal
    And the accessibility tree should hold 0 dialogs
    And there should be no page errors
