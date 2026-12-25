Feature: A work whose folder kolu has not read yet
  A piece of work in progress is a folder on a machine, and kolu asks git
  where that folder is. For a watch of a terminal standing outside any
  repository git never answers — there is no branch to ask about — so the
  work stays one whose folder kolu has not read.

  The card says that in ONE line, where the worktree would be. The Files part
  is not drawn at all: "Nothing written yet" would claim to know what is in a
  folder nobody has looked in, and the same sentence twice reads like two
  different facts. The reader says the same line over the document, rather
  than the error face a file that cannot be fetched used to produce.

  Background:
    Given the terminal is ready
    And the conductor is on a fresh conversation

  Scenario: The card says the unread folder once, and draws no Files part
    When I ask the conductor to watch the first terminal
    Then the work card should say kolu has not read the work's folder, once
    And the work card should draw no Files part
    And I capture the conductor's "work column" as "pr2460-card-unread-folder"
    And there should be no page errors

  Scenario: A file of that work opens in the reader and says where it would be read from
    # THE QUESTION CARRIES THE WAY IN, as it does for a plan that exists: the
    # ask names a file, so the card offers to read it. What opens is the
    # reader, saying kolu has not read the folder — not a 404.
    When I ask the conductor to watch the first terminal
    And I ask the conductor to put the plan up for approval
    Then the work's question should offer to read the plan
    When I press the question's Read button
    Then the reader should be open on ".waterfall/plan.md"
    And the reader should say kolu has not read the work's folder
    And I capture the screen as "pr2460-reader-unread-folder"
    And there should be no page errors
