Feature: Terminal
  Terminal canvas rendering, resizing, and keyboard shortcuts.

  Background:
    Given the terminal is ready

  # `@shipped-build`: one of the scenarios `ci::e2e-prod` runs on the
  # production build — it boots, connects and opens a terminal that takes input.
  @shipped-build
  Scenario: Terminal accepts input
    When I run "echo kolu-test"
    Then the terminal canvas should be visible
    And there should be no page errors

  Scenario: Terminal survives browser refresh
    When I run "echo kolu-refresh-test"
    And I refresh the page
    And the terminal is ready
    Then the terminal should contain "kolu-refresh-test"
    And there should be no page errors

  Scenario: Canvas fills its tile container
    # Canvas tiles are fixed-size on the freeform 2D canvas; the xterm fills
    # its tile, not the full viewport. The pre-#622 "shrink with viewport"
    # scenarios are removed — tile resize is a per-tile gesture now (the
    # eight resize handles), not a side-effect of window resize.
    Then the canvas should fill at least 90% of its container
    And there should be no page errors

  Scenario: Canvas fills container after zoom
    When I zoom in 2 times
    Then the canvas should fill at least 90% of its container
    When I zoom out 3 times
    Then the canvas should fill at least 90% of its container
    And there should be no page errors

  Scenario: Zoom shortcuts do not leak keystrokes
    Given I intercept oRPC sendInput calls
    When I zoom in 1 time
    And I zoom out 1 time
    Then no sendInput call should contain "=" "-" "+"
    And there should be no page errors

  Scenario: Initial resize is sent to PTY on connect
    When I run "echo $COLUMNS > /tmp/kolu-test-cols"
    Then the file "/tmp/kolu-test-cols" should contain a number greater than 80
    And there should be no page errors

  Scenario: Screen state includes scrollback beyond viewport
    When I run "for i in $(seq 1 50); do echo scrollback-line-$i; done"
    Then the screen state should contain "scrollback-line-1"
    And the screen state should contain "scrollback-line-50"
    And the screen state should have at least 50 lines
    And there should be no page errors

  Scenario: Scrollback retains more than 1000 lines
    When I generate 2000 lines of output
    Then the screen state should contain "scroll-test-1"
    And the screen state should contain "scroll-test-2000"
    And there should be no page errors

  Scenario: Clicking terminal focuses input
    When I click the terminal canvas
    Then the terminal input should be focused
    And there should be no page errors

  Scenario: Clicking the tile title bar keeps terminal input focused
    # Regression guard: clicking the tile's title bar (or any chrome
    # around the xterm canvas) must not steal focus from xterm — the
    # user should keep typing after aiming at the title bar. Fixed by
    # preventDefault on mousedown in CanvasTile (prevents browser's
    # default focus shift without interfering with drag/double-click).
    When I click the terminal canvas
    Then the terminal input should be focused
    When I click the terminal tile title bar
    Then the terminal input should be focused
    And there should be no page errors

  Scenario: Canvas refits its tile after tab visibility change
    # Tab-hidden xterms can lose their grid measurement. The post-visible
    # refit must re-fill the tile container regardless of viewport size.
    When I simulate a tab visibility change
    Then the canvas should fill at least 90% of its container
    And there should be no page errors

  Scenario: Zoom changes font size
    Given I note the font size
    When I zoom in 1 time
    Then the font size should be larger than before
    When I zoom out 2 times
    Then the font size should be smaller than the original
    And there should be no page errors

  Scenario: Zoom only affects the focused canvas tile
    # Regression for #1238: in canvas mode every tile is `visible`, so gating
    # the zoom keydown listener on `visible` made Cmd/Ctrl +/- zoom every open
    # terminal at once — two tiles could never be aligned to the same font
    # size. Zoom must touch only the focused tile.
    When I create a terminal with keyboard shortcut
    Then there should be 2 canvas tiles
    And I wait for all terminals to settle
    And I note the font size of each terminal
    And I zoom in 2 times
    Then only the focused terminal's font size should have changed
    And there should be no page errors
