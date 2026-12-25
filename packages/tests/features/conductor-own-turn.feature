Feature: The agent's own turn, and a message it never answers
  A Conductor agent can be in a turn NOBODY prompted: the wrapped CLI picks up
  work of its own and says so (`session_state_changed`, forwarded as a raw
  message), which is the only thing that says it is running. kolu reads that
  word — the status line says working, and a message a person sends meanwhile
  goes out on the wire and is marked queued until the agent takes it up.

  The guard is for when it never does. With the agent saying idle and a
  person's message still unanswered a minute later, the chat says so: their
  next message is what releases it, and until this line nothing on screen said
  there was anything to release.

  Background:
    Given the terminal is ready
    And the conductor is on a fresh conversation

  Scenario: A message sent during the agent's own turn waits, and is taken up
    When I send the conductor the prompt "work on your own"
    Then the conductor transcript should show a row of kind "agent" saying "keep going by myself"
    And the conductor status should say the agent is working
    When I send the conductor the prompt "look at the parser while you are there"
    Then the conductor transcript's last row should be my message "look at the parser while you are there", marked "queued"
    And I capture the conductor's "chat" as "pr2460-queued-own-turn"
    Then the conductor transcript should show a row of kind "agent" saying "took that in, and done"
    And the conductor transcript should mark no user row "queued"
    And there should be no page errors

  Scenario: A message the agent says it is idle over is said in the chat
    # THE UNPATCHED ADAPTER: the message is taken into the agent's own turn
    # and answered by nobody. A minute later the chat says so, and the next
    # message releases it — which is what the line tells the person to do.
    When I send the conductor the prompt "work on your own and swallow it"
    Then the conductor transcript should show a row of kind "agent" saying "keep going by myself"
    When I send the conductor the prompt "have you started on the parser"
    Then the conductor should say the agent is idle over my unanswered message
    And I capture the conductor's "chat" as "pr2460-idle-notice"
    When I send the conductor the prompt "say hello"
    Then the conductor transcript should show a row of kind "agent" saying "hello back"
    And there should be no page errors
