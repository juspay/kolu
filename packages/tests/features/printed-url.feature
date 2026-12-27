Feature: Printed URL joins the scanner (PRT4)
  Agents print `http://localhost:5173/` constantly, and "localhost" in the
  viewer's browser is the wrong machine. Clicking a loopback URL raises a card
  at the cursor that answers through the door machinery — forward & open, path
  preserved. The printed URL is an entry point, never a fact: every affordance
  is earned by a click-time join against the scanner's observations.

  Background:
    Given the terminal is ready

  Scenario: Clicking a printed loopback URL opens the page through the door
    # Headline: a real PTY prints a real URL; the click lands the page's own
    # body through the door, path preserved.
    When I start a path-aware listener on port 8130 bound to loopback only
    And I press the toggle inspector shortcut
    Then the right panel should be visible
    When I click the right panel tab "inspector"
    Then the inspector should show port 8130 as needing a forward
    When I print the URL "http://localhost:8130/hello/path"
    And I click the terminal web link "http://localhost:8130/hello/path"
    Then the printed-url card should be open with join state "joined"
    When I click forward-and-open on the printed-url card
    Then the forwarded tab should load the listener path "/hello/path"
    And there should be no page errors

  Scenario: An open card upgrades live when the listener appears
    # The join is a live derivation, never frozen at click. Print first, open
    # the card while nothing is listening, then bind — the card upgrades.
    When I print the URL "http://localhost:8131/soon"
    And I click the terminal web link "http://localhost:8131/soon"
    Then the printed-url card should be open without a known listener
    When I start a path-aware listener on port 8131 bound to loopback only
    Then the printed-url card should upgrade to join state "joined"
    And there should be no page errors

  Scenario: A detached server's printed URL is found on the host
    # `odu web-daemon` and anything under `setsid` leave the terminal's process
    # tree and keep serving the URL the terminal printed. The card used to say
    # "nothing is listening yet" about them; the host-wide scan finds the server,
    # the terminal's Ports section claims it (marked detached), and the door the
    # card opens is not reaped out from under it.
    When I start a detached path-aware listener on port 8133 bound to loopback only
    And I print the URL "http://localhost:8133/detached"
    And I click the terminal web link "http://localhost:8133/detached"
    Then the printed-url card should be open with join state "elsewhere"
    And the printed-url card should mark the server detached
    When I click forward-and-open on the printed-url card
    Then the forwarded tab should load the listener path "/detached"
    When I press the toggle inspector shortcut
    Then the right panel should be visible
    When I click the right panel tab "inspector"
    Then the inspector should show port 8133 as a detached server of this terminal
    And the forward for port 8133 should survive the reaper
    And there should be no page errors

  Scenario: Cmd-click bypasses the card and opens the raw URL
    # A live listener so the raw open is a real navigation, not chrome-error
    # from a refused connection (nothing was bound on the prior cut).
    When I start a path-aware listener on port 8132 bound to loopback only
    And I print the URL "http://localhost:8132/"
    And I cmd-click the terminal web link "http://localhost:8132/"
    Then the printed-url card should not be open
    And a raw popup should have opened for "http://localhost:8132/"
    And there should be no page errors

  Scenario: A hyperlink opens its hidden address with one click
    # OSC 8: the text on screen is not the address. Hovering shows where it
    # goes; one click opens it like a printed URL, with no browser dialog.
    # The dock goes to its rail first: in a narrow window (the 1280×720 the
    # evidence recording uses) the full dock overlays the tile's left edge,
    # where the link is printed.
    When I collapse the dock to rail
    And I print a hyperlink to "http://osc8.kolu-e2e.test/docs" reading "the docs"
    And I hover the hyperlink text "the docs"
    Then the link hover label should show "http://osc8.kolu-e2e.test/docs"
    When I click the hyperlink text "the docs"
    Then a new page should have opened for "http://osc8.kolu-e2e.test/docs"
    And no browser dialog should have appeared
    And there should be no page errors

  Scenario: A hyperlink in a split tab is still a link after switching tabs
    # Selecting another tab of a split panel hides this one at once; selecting
    # it again repaints the pane from the daemon's copy of its screen. The link
    # must come back as a link: the same cells, label and one-click open.
    When I create a sub-terminal via command palette
    And I print a hyperlink to "http://osc8.kolu-e2e.test/split" reading "the docs" in the sub-terminal
    And I note the cells of the hyperlink text "the docs"
    And I create another sub-terminal via command palette
    Then the sub-panel tab bar should have 2 tabs
    When I click sub-panel tab 1
    Then the cells of the hyperlink text "the docs" should read as noted
    When I hover the hyperlink text "the docs"
    Then the link hover label should show "http://osc8.kolu-e2e.test/split"
    When I click the hyperlink text "the docs"
    Then a new page should have opened for "http://osc8.kolu-e2e.test/split"
    And no browser dialog should have appeared
    And there should be no page errors

  Scenario: A hyperlink is still a link after the page reloads
    # A reload paints every pane from the daemon's copy of its screen.
    When I print a hyperlink to "http://osc8.kolu-e2e.test/reload" reading "the docs"
    And I note the cells of the hyperlink text "the docs"
    And I reload the page and wait for ready
    Then the cells of the hyperlink text "the docs" should read as noted
    When I hover the hyperlink text "the docs"
    Then the link hover label should show "http://osc8.kolu-e2e.test/reload"
    When I click the hyperlink text "the docs"
    Then a new page should have opened for "http://osc8.kolu-e2e.test/reload"
    And no browser dialog should have appeared
    And there should be no page errors

  Scenario: A hyperlink in scrolled-back lines opens its own address after a reload
    # A reload paints only the recent screenful (1,000 lines); older lines come
    # back from the daemon as you scroll up, are parsed in a scratch terminal
    # and moved into the page's. The second link takes the reloaded page's
    # first link number, the number the scratch gives the older link too: the
    # older link must still open its own address. It also fails if either
    # server hop drops the page's request for links in history.
    When I print a hyperlink to "http://osc8.kolu-e2e.test/older" reading "older docs"
    And I run "seq 1 1500"
    And I print a hyperlink to "http://osc8.kolu-e2e.test/newer" reading "newer docs"
    And I reload the page and wait for ready
    And I scroll the terminal back until the hyperlink text "older docs" is on screen
    And I hover the hyperlink text "older docs"
    Then the link hover label should show "http://osc8.kolu-e2e.test/older"
    When I click the hyperlink text "older docs"
    Then a new page should have opened for "http://osc8.kolu-e2e.test/older"
    And no browser dialog should have appeared
    And there should be no page errors

  Scenario: A hyperlink to a loopback address raises the join card
    When I print a hyperlink to "http://localhost:8134/app" reading "open the app"
    And I click the hyperlink text "open the app"
    Then the printed-url card should be open without a known listener
    And no browser dialog should have appeared
    And there should be no page errors

  Scenario: Cmd-click on a hyperlink opens its raw address
    # Printed first: the listener then holds the shell's foreground, and its
    # page is what the raw open lands on.
    When I print a hyperlink to "http://localhost:8135/raw" reading "raw app"
    And I start a path-aware listener on port 8135 bound to loopback only
    And I cmd-click the hyperlink text "raw app"
    Then the printed-url card should not be open
    And a raw popup should have opened for "http://localhost:8135/raw"
    And no browser dialog should have appeared
    And there should be no page errors

  Scenario Outline: A hyperlink to anything but a web address is not a link
    When I print a hyperlink to "<target>" reading "<text>"
    And I click the hyperlink text "<text>"
    Then nothing should have opened from the click
    And the link hover label should not be shown
    And there should be no page errors

    Examples:
      | target              | text         |
      | file:///etc/passwd  | a local file |
      | javascript:alert(1) | a script     |
