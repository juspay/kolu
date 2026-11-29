@claude-mock
Feature: Claude Code status detection
  When Claude Code is running in a terminal, the canvas tile chrome shows
  its current state (thinking, tool use, awaiting you, waiting). The workspace
  switcher pings the branch when an agent has unread completion.

  Requires KOLU_CLAUDE_SESSIONS_DIR and KOLU_CLAUDE_PROJECTS_DIR env vars
  pointing the server at test-controlled directories.

  Background:
    Given the terminal is ready

  Scenario: Tile chrome shows Claude Code thinking state
    When a Claude Code session is mocked with state "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"
    And there should be no page errors

  Scenario: Tile title leads with the dock's agent-state pip
    # The dock surfaces agent state via a shape-distinct StatePip
    # (spinning ring = working, violet dot = needs you). The same pip
    # leads the canvas-tile title bar, reused verbatim, so the title and
    # the dock speak one agent-state vocabulary and track state together.
    #
    # "awaiting" means BLOCKED ON YOU and nothing else. A turn that merely
    # ended is "linger" — the dimmed just-finished cue. The two used to
    # share the one name, which is exactly how a question waiting on a
    # human came to be drawn at the same strength as an agent that had
    # simply stopped.
    When a Claude Code session is mocked with state "thinking"
    Then the tile title state pip should be "working"
    When the Claude Code session state changes to "waiting"
    Then the tile title state pip should be "linger"
    When the Claude Code session state changes to "awaiting_user"
    Then the tile title state pip should be "awaiting"
    And there should be no page errors

  Scenario: Claude Code state updates from thinking to waiting
    When a Claude Code session is mocked with state "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"
    When the Claude Code session state changes to "waiting"
    Then the tile chrome should show an agent indicator with state "waiting"
    And there should be no page errors

  Scenario: Claude Code state cycles waiting → thinking → waiting
    When a Claude Code session is mocked with state "waiting"
    Then the tile chrome should show an agent indicator with state "waiting"
    When the Claude Code session state changes to "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"
    When the Claude Code session state changes to "waiting"
    Then the tile chrome should show an agent indicator with state "waiting"
    And there should be no page errors

  Scenario: Previous-session JSONL in the project dir doesn't confuse detection
    When a Claude Code session is mocked with state "thinking"
    And a newer stale previous-session JSONL exists in the same project dir
    Then the tile chrome should show an agent indicator with state "thinking"
    And there should be no page errors

  Scenario: Workspace switcher pings the branch on unread completion
    When a Claude Code session is mocked with state "waiting"
    And I create a terminal
    And I simulate an attention alert
    Then a workspace switcher branch should be notified
    And there should be no page errors

  Scenario: Visiting an unread agent clears its pill ping
    When a Claude Code session is mocked with state "waiting"
    And I create a terminal
    And I simulate an attention alert
    Then a workspace switcher branch should be notified
    When I click the notified workspace switcher branch
    Then no workspace switcher branch should be notified
    And there should be no page errors

  Scenario: An agent that goes back to work clears its unread ping
    # The other way the amber mark ends: not you opening the terminal, but its
    # agent resuming. The engine's episode-end edge — a terminal leaving BOTH the
    # asking and finished lists — clears the dock unread mark that episode raised.
    #
    # The episode is driven through `awaiting_user` because that class is UNGATED:
    # a `waiting` agent only joins the finished list after the 5s effective-finish
    # quiet window, which is longer than this scenario, so it would never have an
    # episode to end. Both polled indicator checks are the propagation barriers —
    # the mark is only read once the client has the state it follows.
    When a Claude Code session is mocked with state "awaiting_user"
    And I create a terminal
    Then the tile chrome should show an agent indicator with state "awaiting_user"
    When I simulate an attention alert
    Then a workspace switcher branch should be notified
    When the Claude Code session state changes to "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"
    And no workspace switcher branch should be notified
    And there should be no page errors

  Scenario: Tile chrome shows task progress when Claude has tasks
    When a Claude Code session is mocked with state "tool_use"
    And the Claude Code session has 5 tasks with 3 completed
    Then the tile chrome should show task progress "3/5"
    And there should be no page errors

  Scenario: Tile chrome shows running-in-background state with workflow fan-out
    When a Claude Code session is mocked with state "running_background"
    Then the tile chrome should show an agent indicator with state "running_background"
    And the tile chrome should show workflow badge "deep-research"
    And there should be no page errors

  Scenario: A question Claude Code reports lifts thinking to awaiting, and its next report brings it back
    # A pending AskUserQuestion reads as `thinking` on disk — the user's prompt is
    # the newest JSONL entry and the assistant's tool_use reply is buffered in the
    # SDK. Claude Code says it is blocked on a question in a status report
    # (OSC 7501), after asking whether the terminal takes them.
    When a Claude Code session is mocked with state "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"
    When the Claude Code process checks for status reports
    And the Claude Code process reports that it is blocked on a question
    Then the tile chrome should show an agent indicator with state "awaiting_user"
    When the Claude Code process reports that it is working
    Then the tile chrome should show an agent indicator with state "thinking"
    And there should be no page errors

  Scenario: A permission prompt Claude Code reports lifts tool_use to awaiting, and its next report brings it back
    # A permission gate (Write/Edit/Bash/WebFetch approval) is up while the tool
    # call sits on disk, so the session reads as `tool_use`. Claude Code says it
    # is blocked on a permission in a status report.
    When a Claude Code session is mocked with state "tool_use"
    Then the tile chrome should show an agent indicator with state "tool_use"
    When the Claude Code process checks for status reports
    And the Claude Code process reports that it is blocked on a permission
    Then the tile chrome should show an agent indicator with state "awaiting_user"
    When the Claude Code process reports that it is working
    Then the tile chrome should show an agent indicator with state "tool_use"
    And there should be no page errors

  Scenario: Claude Code indicator disappears when session ends
    When a Claude Code session is mocked with state "thinking"
    Then the tile chrome should show an agent indicator with state "thinking"
    When the Claude Code session ends
    Then the tile chrome should not show an agent indicator
    And there should be no page errors
