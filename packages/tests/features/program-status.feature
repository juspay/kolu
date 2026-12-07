Feature: Status from any program
  A program that is not an agent — a build, a deploy, a test runner — can tell
  its terminal how it is doing (the Program Status Protocol, OSC 7501). kolu
  treats it as it treats an agent: a blocked or failed program needs you, its
  row says what it reported in kolu's words with the program's own line
  beside them, and a program that finishes while you look elsewhere chimes
  once and marks its row unread.

  # The window is declared focused, so "not looking" means "moved to another
  # terminal" and not "the headless page has no focus".
  Background:
    Given the terminal is ready
    And I stub the notification sound
    And I simulate the Kolu window regaining focus
    And a program that reports its status is running in this terminal

  Scenario: A blocked program needs you, with its words cleaned and its progress
    When the program reports "blocked"
    Then the program's dock row should need you
    And the program's tile border should say it needs you
    And the dock needs-you strip should show 1 entry
    And the repo header should count 1 needing you
    And the program's dock row should say "deploy · Blocked 60%, asks permission · Apply 3 to add?"
    When the program reports "working"
    Then the program's dock row should say "deploy · Working 40% · Pushing image"
    And the program's dock row should not need you
    And the dock needs-you strip should show 0 entries
    And there should be no page errors

  Scenario: A failed program needs you until the shell comes back
    When the program reports "failed"
    Then the program's dock row should need you
    And the dock needs-you strip should show 1 entry
    And the program's dock row should say "deploy · Failed · exit 1"
    When the program exits
    Then the program's dock row should not need you
    And the dock needs-you strip should show 0 entries
    And there should be no page errors

  Scenario: A program that finishes while you look elsewhere chimes once and marks its row unread
    When I create a terminal
    And the program reports "done"
    Then the notification sound should have played 1 time
    And the program's dock row should be unread
    And the program's dock row should say "deploy · Done · 3 deployed"
    And there should be no page errors

  Scenario: The terminal you are looking at does not ring
    When the program reports "blocked"
    Then the program's dock row should need you
    And the notification sound should have played 0 times
    And the program's dock row should not be unread
    And there should be no page errors
