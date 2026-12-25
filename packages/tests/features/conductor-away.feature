Feature: Away — the Conductor decides what it can while you are gone
  A switch in the conversation's header says whether anybody is there. While
  it is on, a question the Conductor offered to decide itself is recorded as
  its decision and no form is put to anybody; a question that needs a person
  is held and reaches you exactly as one does today. The switch is visible
  from a host tab, it outlives a reload and the server, and turning it off
  writes one summary of what happened.

  Background:
    Given the terminal is ready
    And the conductor is on a fresh conversation

  Scenario: A question the Conductor can decide is recorded, and nobody is asked
    # NO FORM ANYWHERE: not in the chat, not on the card. The decision is on
    # the work instead, tagged as the Conductor's own, and the status line
    # says the same thing the card does — there is nothing here for you.
    Given a repo for the work
    When I ask the conductor to open the work "a sleepy refactor"
    And I answer the work's question with "hand-over" in the chat
    And I turn Away on
    Then the Away switch should be on
    And the conductor tab should be marked away
    When I send the conductor the prompt "ask what it can decide"
    Then the work's decisions should include "back off" decided while away
    And the chat should show no question "What should the flaky check do?" about a work
    And the work should have no open question
    And the conductor status should say nothing is waiting on you
    And there should be no page errors

  Scenario: A question that needs a person is held, and still counts on the tab
    # `only-you` is one of the six reasons a question stays yours. Away
    # changes nothing about how it reaches you: the form in the chat, the
    # form on the card, and the violet count on the Conductor's tab.
    Given a repo for the work
    When I ask the conductor to open the work "a nightly deploy check"
    And I answer the work's question with "hand-over" in the chat
    And I turn Away on
    And I send the conductor the prompt "ask what only I can do"
    Then the chat should show the question "Deploy trial" about a work
    And the shut work card should show the work's question
    And I capture the conductor's "card question" as "question-form"
    And the conductor tab should show a badge of 1
    And the conductor tab badge should be the needs-you one
    And there should be no page errors

  Scenario: Turning Away off writes one summary of what happened
    # THE ANSWER TO "WHAT DID I MISS": one notice, naming every decision the
    # Conductor made for itself and everything still waiting on you — the
    # held question among it. Turning the switch off always answers.
    Given a repo for the work
    When I ask the conductor to open the work "a sleepy refactor"
    And I answer the work's question with "hand-over" in the chat
    And I turn Away on
    And I send the conductor the prompt "ask what it can decide"
    Then the work's decisions should include "back off" decided while away
    When I send the conductor the prompt "ask what only I can do"
    Then the chat should show the question "Deploy trial" about a work
    When I turn Away off
    Then the Away switch should be off
    And the conductor tab should not be marked away
    And the away summary should say "a sleepy refactor"
    And the away summary should say "Retry strategy"
    And the away summary should say "back off"
    And the away summary should say "The plan names no limit."
    And the away summary should say "Decided for you"
    And the away summary should say "Waiting on you"
    And the away summary should say "Did the deploy trial pass on your device?"
    And there should be no page errors

  Scenario: The Conductor's own question is declined while Away is on
    # Its own question tool holds the turn open until a person answers, and
    # nobody will tonight. kolu declines it at once and says so in the chat:
    # the Conductor is not left asking, and the tab counts nothing for it.
    When I turn Away on
    And I send the conductor the prompt "ask me something"
    Then the chat should show kolu's notice saying "kolu declined the question the Conductor asked"
    And the conductor should not be asking
    And the conductor tab should show no badge
    And there should be no page errors

  Scenario: What the Conductor decided is listed for you to read back, and the mark stays
    # THE OTHER HALF OF THE SUMMARY: every decision the Conductor made in your
    # place is a row on the works board while it is unread, and once the last
    # one is read the group goes rather than standing there empty. The mark is
    # kept with the work's own record, so a reload reads the same answer — and
    # only you set it. Read decisions stay on the work's own card.
    Given a repo for the work
    When I ask the conductor to open the work "a sleepy refactor"
    And I answer the work's question with "hand-over" in the chat
    And I turn Away on
    And I send the conductor the prompt "ask what it can decide"
    And I open the work column
    Then the Decided-for-you list should show "Retry strategy" to read
    And the conductor tab should say 1 to read
    And I capture the conductor's "conductor tab" as "pr2470-conductor-to-read"
    And I open the decided row "Retry strategy"
    And I capture the conductor's "decided for you" wide as "decided-desk"
    And I capture the conductor's "decided for you" as "pr2470-decided-row-open"
    When I open the work card
    And I open the work's details
    And I capture the conductor's "work card" as "pr2470-card-decided"
    When I go back to all work
    And I mark "Retry strategy" read
    Then the Decided-for-you section should be gone
    And the conductor tab should show no to-read mark
    And I capture the conductor's "work column" as "pr2470-board-nothing-to-read"
    When I reload the page and wait for ready
    And I enter conductor mode
    And I open the work column
    Then the Decided-for-you section should be gone
    When I send the conductor the prompt "ask what it can decide"
    Then the Decided-for-you list should show "Retry strategy" to read
    And I capture the conductor's "decided for you" as "pr2470-decided-only-unread"
    And there should be no page errors

  Scenario: A decision made while away hands the pull request over, and the card says kolu set it
    # The setup said merge. Once the Conductor decides anything on the work,
    # kolu turns on green to hand over, and the Setup line says that kolu set
    # it and why, rather than showing it as the answer the person gave.
    Given a repo for the work
    When I ask the conductor to open the work "a careful rename"
    And I answer the work's question with "merge" in the chat
    And I turn Away on
    And I send the conductor the prompt "ask what it can decide"
    Then the work's decisions should include "back off" decided while away
    And the work's Setup line should say kolu set on green to hand over
    And there should be no page errors

  Scenario: Away outlives a reload and the server it was set on
    # A switch that says who answers your questions must not quietly go off
    # overnight. The page is reloaded first, then the server process itself
    # is replaced over the same state directory — so what comes back is what
    # was WRITTEN, not what a signal happened to be holding.
    When I turn Away on
    Then the Away switch should be on
    When I reload the page and wait for ready
    And I enter conductor mode
    Then the Away switch should be on
    And the conductor tab should be marked away
    When the kolu server is restarted
    And I enter conductor mode
    Then the Away switch should be on
    And the conductor tab should be marked away
    And there should be no page errors

  Scenario: Pressing Away offers the five lengths, and a pick turns it on
    # A length is part of turning it on, so the press opens the menu and the
    # page asks the server nothing; only a pick begins an Away. While it is
    # on, the switch reads the time left rather than the word alone.
    When I press the Away switch
    Then the Away menu should offer each length
    And the Away switch should be off
    When I pick 8 hours from the Away menu
    Then the Away switch should be on
    And the Away switch should show the time left
    And there should be no page errors

  @mobile
  Scenario: The switch is in the header on a phone, and the row still fits
    # The header is the one part of the conversation both of the phone's tabs
    # carry, which is why the switch lives there and not on the status line.
    # It is the newest thing in an already crowded row, so the row is checked
    # for overflow in a 390px window.
    When I turn Away on
    Then the Away switch should be in the conductor's header
    And the Away switch should be on
    And nothing on screen should reach past the window's right edge
    When I tap the phone's Chat tab
    Then the Away switch should be in the conductor's header
    And nothing on screen should reach past the window's right edge
    And there should be no page errors
