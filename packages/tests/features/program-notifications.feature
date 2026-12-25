Feature: Program notifications
  A program in a terminal can ask for you: it rings the bell, or sends an
  OSC 9 message. When you are not looking at that terminal, kolu chimes once
  and marks its dock row unread, the way it does for a finished agent. The
  terminal you are looking at never rings, and **Attention alerts** off
  silences all of it.

  # The window is declared focused, so "not looking" means "moved to another
  # terminal" and not "the headless page has no focus".
  Background:
    Given the terminal is ready
    And I stub the notification sound
    And I simulate the Kolu window regaining focus

  Scenario: A bell from a terminal you left chimes and marks it unread
    When this terminal rings the bell in 2 seconds
    And I create a terminal
    Then the armed terminal should have spoken
    And the notification sound should have played 1 time
    And the armed terminal's dock row should be unread
    And there should be no page errors

  Scenario: A program's message from a terminal you left chimes and marks it unread
    When this terminal sends the notification "Build passed" in 2 seconds
    And I create a terminal
    Then the armed terminal should have spoken
    And the notification sound should have played 1 time
    And the armed terminal's dock row should be unread
    And there should be no page errors

  Scenario: The terminal you are looking at does not ring
    When this terminal rings the bell in 1 seconds
    Then the armed terminal should have spoken
    And the notification sound should have played 0 times
    And the armed terminal's dock row should not be unread
    And there should be no page errors

  Scenario: Attention alerts off silences a program's bell
    When I click the settings button
    And I click the attention alerts toggle
    And I press Escape
    And this terminal rings the bell in 2 seconds
    And I create a terminal
    Then the armed terminal should have spoken
    And the notification sound should have played 0 times
    And the armed terminal's dock row should not be unread
    And there should be no page errors
