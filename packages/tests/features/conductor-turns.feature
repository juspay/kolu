Feature: A reply stays with the message it answers
  A message sent while the Conductor is still writing its reply waits at the
  bottom of the chat, marked queued, and the reply goes on above it in the
  same paragraph. Stop ends the turn and the message waiting behind it: that
  message is never answered, says it was cancelled before it ran, and can be
  sent again; the next one gets its own reply under it.
  The scripted agent's `talk across turns` turn says the first half of an
  answer, says the second half only once the next message has arrived, and
  ends only when it is stopped: what the scenario does is what moves it.

  Background:
    Given the terminal is ready
    And the conductor is on a fresh conversation

  Scenario: A message sent mid-reply waits below the whole reply, and Stop ends it with the turn
    When I send the conductor the prompt "talk across turns"
    Then the conductor transcript should show a row of kind "agent" saying "The first half of the answer"
    When I send the conductor the prompt "say hello"
    Then the conductor transcript should show a row of kind "agent" saying "written after your next message"
    And the conductor transcript's last row should be my message "say hello", marked "queued"
    And the conductor's reply should be one row saying "The first half of the answer, and the second half", above my message "say hello"
    When I stop the conductor's turn
    Then the conductor transcript should mark a user row "cancelled"
    And the conductor transcript should mark no user row "queued"
    # The waiting message was cancelled with the turn: had it run, its
    # "hello back" would come first, since the agent answers in order.
    When I send the conductor the prompt "hello again"
    Then the row after my message "hello again" should be the conductor saying "hello back"
    And the conductor transcript should show exactly one row of kind "agent" saying "hello back"
    And there should be no page errors

  Scenario: A message Stop ended while it waited still says so after a restart, and goes when sent again
    When I send the conductor the prompt "talk across turns"
    Then the conductor transcript should show a row of kind "agent" saying "The first half of the answer"
    When I send the conductor the prompt "say hello"
    Then the conductor transcript's last row should be my message "say hello", marked "queued"
    When I stop the conductor's turn
    Then the conductor transcript should mark a user row "cancelled"
    And I capture the conductor's "chat" as "pr2503-cancelled-before-it-ran"
    When the kolu server is restarted
    And I enter conductor mode
    Then the conductor transcript should mark a user row "cancelled"
    When I press send again on my message "say hello"
    Then the conductor transcript should show exactly one row of kind "agent" saying "hello back"
    And there should be no page errors
