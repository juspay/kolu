@devin-mock
Feature: Devin status detection
  When Devin runs in a terminal, the canvas tile chrome shows its current
  state, read from Devin's local SQLite session store.

  Background:
    Given the terminal is ready

  Scenario: Devin state updates from thinking to waiting
    When a Devin session is mocked with state "thinking"
    Then the tile chrome should show a Devin indicator with state "thinking"
    When the Devin session state changes to "waiting"
    Then the tile chrome should show a Devin indicator with state "waiting"
    And there should be no page errors

  Scenario: Devin running a tool shows tool use
    When a Devin session is mocked with state "tool_use"
    Then the tile chrome should show a Devin indicator with state "tool_use"
    And there should be no page errors

  Scenario: Devin asking a question shows it is awaiting the user
    When a Devin session is mocked with state "awaiting_user"
    Then the tile chrome should show a Devin indicator with state "awaiting_user"
    And there should be no page errors
