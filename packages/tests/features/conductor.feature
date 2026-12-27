Feature: The Conductor
  ONE ACP conversation for the whole fleet — hosted by kolu-server, not by any
  one host's padi — reached from its own `◆ Conductor` tab, first in the chrome
  bar's tab row, drawn like the host tabs and deliberately not one of them. Every
  scenario runs against a scripted ACP adapter the harness points
  `KOLU_ACP_AGENT` at, so the frames the panel draws are frames a real agent
  could have sent — not a stubbed store.

  Background:
    Given the terminal is ready
    # kolu-server holds ONE conversation for the life of the server, and the
    # suite's worker shares one server across every scenario in this file. So a
    # scenario that inherited the last one's conversation would inherit its
    # turns too — a question still waiting on an answer leaves every later
    # prompt `queued` behind it, and the failure surfaces three scenarios away
    # from its cause. A fresh session is the isolation: the old one is left,
    # the standing prompt is taught again, and nothing is in flight.
    #
    # THE GESTURE, as the product now spells it: the `⋯` menu beside the
    # composer, `New session`, and then a second press to confirm — a wipe is
    # not something one stray click may do. And it IS a wipe: the transcript
    # goes empty rather than gaining a `— new session —` divider under the old
    # rows, so this arrangement is proved by a transcript with no rows in it
    # and a conversation back at `idle`.
    And the conductor is on a fresh conversation

  Scenario: Entering the conductor gives the chat the whole workspace
    # The view is CHAT ONLY: no dock, no fleet list, no peek pane, no canvas.
    # So the proof is that the pane covers everything below the chrome bar —
    # a pane sharing the width with a sidebar or a peek column would fail this
    # without anybody having to name the column that came back.
    #
    # The Background left us IN the conversation, so it is left FIRST — the
    # chord then proves it enters rather than that it was already there. `Esc`
    # is the leave here and the chord is the leave below, because both are
    # offered and they must agree.
    When I press Escape
    Then the conductor pane should not be visible
    When I create a terminal
    And I press the conductor shortcut
    Then the conductor pane should be visible
    And the conductor pane should fill the workspace
    And the conductor tab should be active
    When I press the conductor shortcut
    Then the conductor pane should not be visible
    And there should be no page errors

  Scenario: The conductor entry is a destination, not a host
    # It shares the tab row with the hosts and is NOT one of them: no host key,
    # no entry in the host map, nothing in the host switcher. The round trip is
    # the other half of the same claim — `⌘⇧O` back lands on the host tab you
    # came from, which it can only do because selecting the conversation never
    # touched which host is active.
    When I press Escape
    Then the conductor pane should not be visible
    And I note the active host tab
    When I create a terminal
    And I press the conductor shortcut
    Then the conductor pane should be visible
    And the conductor tab should be active
    And no host tab should be the conductor
    When I press the conductor shortcut
    Then the conductor pane should not be visible
    And the active host tab should be the one I noted
    And there should be no page errors

  Scenario: The Conductor is the first tab, and the only one lit while you are in it
    # A place you go is a tab, so the conversation is one: FIRST in the row,
    # before the hosts. Exactly one tab looks current — in the conversation no
    # host tab is lit, and the controls that describe a host's canvas (the
    # posture control, the dock and inspector toggles) are not drawn, because
    # there is no canvas on screen for them to describe. Back on the host, both
    # return.
    When I press Escape
    Then the conductor pane should not be visible
    When I create a terminal
    Then the conductor tab should come first in the tab row
    And exactly one host tab should look current
    And the host view controls should be shown
    When I press the conductor shortcut
    Then the conductor tab should be active
    And no host tab should look current
    And the host view controls should not be shown
    When I press the conductor shortcut
    Then the conductor pane should not be visible
    And exactly one host tab should look current
    And the host view controls should be shown
    And there should be no page errors

  Scenario: A prompt round trip draws the agent's answer
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "say hello"
    Then the conductor transcript should show a row of kind "user" saying "say hello"
    And the conductor transcript should show a row of kind "agent" saying "hello back"
    And the conductor status should read "idle"
    And there should be no page errors

  Scenario: The agent really has hold of kolu's own MCP server
    # The one failure that looks like success: an agent whose kolu server did
    # not connect carries on running shell commands itself, and the only sign
    # is a word on the roster strip nobody is reading. kolu-server proves the
    # fleet MCP endpoint before it hands the URL over; this is the other end of
    # that — the AGENT'S own report, which only arrives at the start of a turn,
    # so this has to follow one. Before anything is said the row reads `handed`,
    # which is the honest "handed over, nobody has reported either way".
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "say hello"
    Then the conductor transcript should show a row of kind "agent" saying "hello back"
    And the conductor roster should show "kolu" as connected
    And there should be no page errors

  Scenario: The agent reads this fleet's terminals through kolu's own MCP face
    # THE HANDS, END TO END. The scenario above proves the agent was HANDED a
    # kolu server; this one proves the server answers. The fixture agent opens
    # a real MCP session on the loopback endpoint kolu-server put on its
    # `session/new` and reads two resources — the roster and the fleet's
    # terminals — then says what it read. Every seam of the fleet face is on
    # that path: the MCP door, the expose map, the `FleetHosts` port, padi's
    # client face, and the served host map its calls are dialled into. A face
    # built over a surface the server does not serve answers here with
    # `no handler bound at "surface/padi/terminals/keys"` instead of a
    # terminal, which is exactly how this shipped broken once.
    #
    # SINGLE-HOST LANE, recorded rather than faked. This worker holds one padi
    # (`local`), the same limit `ports.feature` states for its remote leg. So
    # what IS proved here is that the fleet face reaches a REAL padi through
    # the REAL mounting and answers a terminal that really exists on the
    # machine the suite just created it on. What is NOT proved is the
    # multi-host fold — that a second host's rows and terminals merge in roster
    # order and that a per-host refusal names its host. Those need a second
    # padi: run this same suite with `KOLU_E2E_PADI_HOST=<disposable host>`
    # (see `packages/tests/support/hooks.ts` — it is DESTRUCTIVE and demands
    # `KOLU_E2E_SSH_DESTRUCTIVE_ACK=1`), where the roster line below carries
    # that host too. The merge itself is pinned without a machine in
    # `packages/kolu-mcp/src/fleet/fleet.test.ts`.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "list the fleet"
    Then the conductor transcript should show a row of kind "agent" saying "fleet hosts: local=connected"
    And the conductor transcript should show a row of kind "agent" saying "fleet terminals: local/"
    And there should be no page errors

  Scenario: A kolu tool call is drawn as a card that knows what it means
    # The whole point of the kolu-aware cards: a call to one of OUR tools is
    # read structurally, so the row can name the terminal and offer to open it
    # — rather than printing JSON the way an unrecognised tool's card does.
    When I create a terminal
    And I enter conductor mode
    And I ask the conductor to adopt the terminal
    Then the conductor transcript should show a "create" tool card
    And that tool card should name the terminal "fix-parser"
    And that tool card should offer to open its tile
    And there should be no page errors

  Scenario: A tool card names the host it acted on, and opens that tile
    # One conversation drives terminals on every machine, so a card naming only
    # `fix-parser` would not say where the agent typed — and "open tile" goes to
    # a different tab depending on the answer. The fixture answers
    # `lifecycle_create` in the fleet grammar (a `host` on the call, a `host/id`
    # ref in the answer), which is exactly what the card reads.
    #
    # SINGLE-HOST LIMIT, recorded rather than faked: this worker has one padi
    # (`local`) — the same limit `ports.feature` states for its remote leg and
    # `terminal-switcher.feature` for its cross-host paths. So the host named
    # here is the local one and the tab switch is to the tab already selected;
    # what IS proved end to end is that the card carries a host at all, that it
    # is the host the agent named, and that pressing it leaves the conversation
    # and lands focus on that terminal's tile. The second-host leg lives in
    # `packages/client/src/conductor/ConductorToolCard.test.tsx`, where a
    # remote ref can be handed in without pretending a machine exists.
    When I create a terminal
    And I enter conductor mode
    And I ask the conductor to adopt the terminal
    Then the conductor transcript should show a "create" tool card
    And that tool card should name the host "local"
    When I open that tool card's tile
    Then the conductor pane should not be visible
    And the adopted terminal should be the focused tile
    And there should be no page errors

  Scenario: Look reads the agent's screen from inside the chat
    When I leave the conductor for the host tab
    And I create a terminal
    And I run "echo kolu-look-$((6*7))"
    And I ask the conductor to adopt the terminal I am in
    Then the conductor transcript should show a "create" tool card
    And that tool card should say how its terminal is doing
    When I look at that tool card's terminal
    Then the look should show "kolu-look-42"
    When I press Escape
    And I press Escape
    And I close the active terminal via command palette
    And I enter conductor mode
    Then that tool card should say its terminal is gone
    And there should be no page errors

  Scenario: The calls a turn makes before the Conductor speaks fold into Details
    # A quiet chat: the settled calls of a run are ONE closed disclosure that
    # says how many calls it holds — including a turn that opens with its
    # calls, right after the human's message, which is how most turns start.
    # A failed call is news and is never folded away.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "work quietly"
    Then the conductor transcript should show a row of kind "agent" saying "Found what I needed."
    And the conductor transcript should fold 2 tool calls into one closed Details
    And the failed tool call should stay in the flow
    When I open the Details fold
    Then the Details fold should show its 2 tool calls
    And there should be no page errors

  Scenario: The calls fold while the Conductor is still working
    # A turn can work for minutes before it says a word; what a person sees
    # meanwhile is one "Details" and the call in flight, not a wall of
    # finished cards. The fold they open while it works is the same fold —
    # still open — once the last call settles into it and the prose arrives.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "work in flight"
    Then the conductor transcript should fold 2 tool calls into one closed Details
    And the running tool call should stay in the flow
    When I open the Details fold
    Then the conductor status should read "working"
    And the conductor transcript should show a row of kind "agent" saying "Found what I needed."
    And the Details fold should still be open, holding 3 tool calls
    And there should be no page errors

  Scenario: A wipe forgets the calls, so the next turn's cards come back
    # THE ORDER THIS SUITE USED TO DEPEND ON. The scripted agent sends the
    # SAME call ids every time it is asked the same thing — which is what a
    # real agent does, since ids are numbered inside a conversation and the
    # next one starts at one again. While "New session" emptied only
    # kolu-server's copy of the rows and left the ACP harness's own row map
    # standing, those calls were read as repeats of rows nobody was holding
    # any more: the turn ran and the panel stayed empty. The two fold
    # scenarios above only passed because the default 4-way split never put
    # them on one worker, and the Background's wipe between them is exactly
    # this. Both turns are in ONE scenario here, so the claim holds at any
    # parallelism and in any order.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "work quietly"
    Then the conductor transcript should fold 2 tool calls into one closed Details
    When I start a new conductor session
    Then the conductor transcript should be empty
    When I send the conductor the prompt "work quietly"
    Then the conductor transcript should show a row of kind "agent" saying "Found what I needed."
    And the conductor transcript should fold 2 tool calls into one closed Details
    And the failed tool call should stay in the flow
    And there should be no page errors

  Scenario: An unrecognised tool gets the generic card, never a kolu one
    # The direction this is safe to fail in. A tool the harness cannot
    # positively name as one of the servers WE handed over must not acquire a
    # kolu reading by resembling one.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "use its own tool"
    Then the conductor transcript should show a "generic" tool card
    And there should be no page errors

  Scenario: A tool card's details hold what it was asked and what it answered
    # THE TWO HALVES ARRIVE APART: the call's arguments ride its announcement
    # and its answer a later frame that repeats none of them, which is how
    # every adapter kolu reads sends them. The fold under the card holds both,
    # what was asked first; one that kept only the newest frame showed the
    # answer and lost what was asked.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "list the files"
    Then the conductor transcript should show a "generic" tool card
    When I open that tool card's folded payload
    Then that tool card's payload should hold "ls" and then "README.md"
    And I capture the conductor's "chat" as "pr2515-call-details-both-halves"
    And there should be no page errors

  Scenario: A minified 5 KB payload stays inside its card
    # THE SHAPE THAT BROKE THE LAYOUT: `ListMcpResourcesTool` answers with its
    # JSON as one minified line, and such a line holds no break opportunity at
    # all where a value is a long hash — so nothing in it is a place a browser
    # may wrap. A card that neither wraps nor contains it is as wide as the
    # line, and because every box between it and the document is a flex or
    # grid child whose default `min-width: auto` refuses to shrink below its
    # content, the TRANSCRIPT, the PANE and then the DOCUMENT all become that
    # wide. What the reader sees is the chrome bar's right cluster pushed off
    # the window and a stray rule down the middle of the screen — symptoms
    # three layers away from the card that caused them.
    #
    # THE PAYLOAD IS MEASURED OPENED, because a `<details>` that is shut has no
    # layout: a closed-card measurement reads `display: none` and would pass
    # against any markup at all. For the same reason this assertion lives HERE
    # and not in the client's unit lane — happy-dom has no layout engine, so
    # every width it reports is zero and `scrollWidth <= clientWidth` is true
    # there however broken the card is.
    #
    # THE THREE THINGS ASSERTED ARE DIFFERENT. A block with `overflow-x: auto`
    # CONTAINS a 25 000 px line and is unreadable; a block with
    # `overflow: hidden` CUTS it and loses what the agent read. Both satisfy
    # containment, so readability (the line wrapped) is its own assertion.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "list the resources"
    Then the conductor transcript should show a "generic" tool card
    When I open that tool card's folded payload
    Then that tool card should keep the payload inside it
    And that tool card's payload should be readable without scrolling sideways
    And the page should be no wider than the window
    # AND AT NARROWING WINDOWS, down to the width below which this chrome is
    # swapped for the phone layout. Each step measures two things: that nothing
    # in the pane has pushed the document past the window, and that the chrome
    # bar's own row still fits — the row whose right cluster went off screen in
    # the report this scenario comes from.
    #
    # WHAT THIS LANE CANNOT PROVE: the worker holds ONE padi (`local`), the
    # same limit `ports.feature` states for its remote leg, so the host strip
    # here has a single tab and never folds. The five-host fold — tabs going
    # into `⋯ +N` before anything collides — is pinned without a machine in
    # `packages/client/src/host/hostOverflow.test.ts`, against the same pure
    # function the strip calls with real measured widths. What IS proved here
    # is the arithmetic's INPUT: the strip's measured width is the row's true
    # leftover after the identity rail, the `◆ Conductor alpha` tab ahead of
    # it and the control cluster have taken theirs, which is the premise that
    # fold rests on and the one a new member of the row could silently break.
    When I resize the viewport to 1024x768
    Then that tool card should keep the payload inside it
    And the page should be no wider than the window
    And the chrome bar should fit the window
    When I resize the viewport to 820x768
    Then the page should be no wider than the window
    And the chrome bar should fit the window
    When I resize the viewport to 700x768
    Then the page should be no wider than the window
    And the chrome bar should fit the window
    When I resize the viewport to 660x768
    Then the page should be no wider than the window
    And the chrome bar should fit the window
    And there should be no page errors

  Scenario: A question the agent asks is answered from the transcript
    # And the answer STAYS: a settled card is the record of the exchange, so
    # the question and what was said to it are both still on screen after the
    # form is gone — not the bare word `answered`.
    #
    # The tab's badge is what is WAITING ON YOU, so a question with nothing
    # else in flight is one thing: a violet `1` that goes away with the
    # answer, rather than a number about how busy the conversation is.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "ask me something"
    Then the conductor should be asking
    And the conductor's question should show no preview
    And the conductor tab should show a badge of 1
    And the conductor tab badge should be the needs-you one
    When I answer the conductor's question with "30"
    Then the conductor should not be asking
    And the conductor tab should show no badge
    And the answered question should read "Retention — 30"
    And there should be no page errors

  Scenario: An option's preview is shown under the question, and its Other box is part of it
    # The Claude adapter's own form fields: options that carry a preview (a
    # mockup the agent wrote), and the question's "Other" box marked as its
    # own. The steps walk which option's preview is shown, drawn exactly as
    # written, and that an option with none shows none.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "ask me with previews"
    Then the conductor should be asking
    And the conductor's question should say "Which wood for the shelves?"
    And the option "oak" of the conductor's question should be described as "Heavy and dark"
    And the option "pine" of the conductor's question should show no description
    And the conductor's question should preview "oak" as:
      """
      +----------------------+
      |  OAK SHELF           |
      |    depth    30 cm    |
      |    finish   oiled    |
      +----------------------+
      """
    And I capture the conductor's "chat" as "ask-option-preview"
    When I pick "birch" in the conductor's question
    Then the conductor's question should preview "birch" as:
      """
        birch
          pale grain
          clear lacquer
      """
    When I move keyboard focus to "oak" in the conductor's question
    Then the conductor's question should preview "oak" as:
      """
      +----------------------+
      |  OAK SHELF           |
      |    depth    30 cm    |
      |    finish   oiled    |
      +----------------------+
      """
    When I pick "pine" in the conductor's question
    Then the conductor's question should show no preview
    And the Other box "question_0_custom" should be drawn inside its question
    When I answer the conductor's question with "pine"
    Then the conductor should not be asking
    And the answered question should read "Wood — pine"
    And there should be no page errors

  Scenario: A question says what it asks and what each option means, under the reply that explains it
    # The Claude adapter's own form for ONE multi-select question, asked after
    # a paragraph of prose. Three things a person needs while the form waits:
    # the reply is still on screen above the form, the form says the question
    # in a sentence and not only its one-word header, and every option says
    # what picking it means, on the option, without hovering.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "explain then ask"
    Then the conductor should be asking
    And I capture the conductor's "chat" as "ask-option-descriptions"
    And the conductor's reply "Two shelves fit this wall." should be drawn above its question, in the chat's visible area
    And the option "oil" of the conductor's question should be described as "Soaks in and darkens the grain a little"
    And the option "wax" of the conductor's question should be described as "A soft sheen that needs a new coat each year"
    And the option "lacquer" of the conductor's question should be described as "A hard clear coat that shrugs off spills"
    And the option "paint" of the conductor's question should be described as "Hides the grain under one flat colour"
    And the conductor's question should say "Which finishes should the shelves get?"
    When I pick "oil" in the conductor's question
    And I answer the conductor's question with "lacquer"
    Then the conductor should not be asking
    And the answered question should read "Finish — oil · lacquer"
    And there should be no page errors

  Scenario: An unanswered question is a needs-you source from the tab row
    # Leave the conversation and its pane is gone — the chrome-bar entry is the
    # whole of its presence on a host tab, so the ask has to show on the tab
    # without the pane mounted to show it from. The question belongs to no
    # piece of work — it is the conversation's own — and it still counts,
    # because the badge counts what waits on YOU wherever it came from.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "ask me something"
    Then the conductor should be asking
    When I press Escape
    Then the conductor pane should not be visible
    And the conductor tab should show a badge of 1
    And the conductor tab badge should be the needs-you one
    And there should be no page errors

  Scenario: A question from the Conductor chimes wherever you are, and a reload does not ring for it
    # The Conductor's question rings the same bell a terminal waiting on you
    # does — same sound, same Attention alerts switch. The sound is recorded
    # rather than heard, and whether the window has focus is DECLARED rather
    # than raced: an Escape pressed against the fixture's question would be a
    # coin toss about which landed first.
    #
    # The second half is the in-front rule. A question that appears in the
    # conversation you are reading, in a focused window, still chimes — you
    # may be reading another part of the screen — and raises no desktop
    # popup, because you are already there. A page cannot show a test the
    # popup, so that half is pinned by a unit test (`useAttention.test.ts`);
    # here the count going from one to two is the chime. It is a DIFFERENT
    # question (the harness never reuses an id), and the first one, answered,
    # does not ring again: exactly two, not three.
    #
    # The third is the reload. That question is still open; leave the
    # conversation so a host tab is on screen, and reload. The question was
    # there before the page was, so finding it is a discovery, not an
    # arrival: the new page must not ring. The tab's needs-you badge is the
    # proof the server's first frame has landed — the bell reads that same
    # frame — so silence after it is silence, not a frame still in flight.
    # The badge reads `1` because the number is what WAITS ON YOU, and an
    # unanswered question is one such thing.
    When I create a terminal
    And I stub the notification sound
    And I enter conductor mode
    And I simulate the Kolu window losing focus
    And I send the conductor the prompt "ask me something"
    Then the conductor should be asking
    And the notification sound should have played 1 time
    When I simulate the Kolu window regaining focus
    And I answer the conductor's question with "30"
    Then the conductor should not be asking
    When I send the conductor the prompt "ask me something"
    Then the conductor should be asking
    And the notification sound should have played 2 times
    When I press Escape
    Then the conductor pane should not be visible
    When I reload the page
    Then the conductor tab should show a badge of 1
    And the conductor tab badge should be the needs-you one
    And the notification sound should have played 0 times
    And there should be no page errors

  Scenario: A pasted image rides the message as an attachment
    # The whole attachment path, end to end: the browser reads the clipboard's
    # PNG, puts its bytes on kolu-server in frame-bounded chunks through
    # `conductor.attach` (the chip says `uploading…` until they land under
    # the server's state dir), and the prompt then NAMES the file rather than
    # carrying it. The user row is where that join is visible — a row with no
    # attachment means the bytes and the message never met, which is the one
    # failure a chip that looks ready cannot tell you about.
    When I create a terminal
    And I enter conductor mode
    And I paste an image into the conductor composer
    Then the conductor composer should show a settled attachment chip
    When I send the conductor the prompt "look at this"
    Then the conductor transcript should show a user row carrying an image attachment
    And the conductor transcript should show a row of kind "agent" saying "hello back"
    And there should be no page errors

  Scenario: The transcript comes back after a reload
    # kolu-server persists the rows and serves them BEFORE the agent is up, so a
    # reload shows the conversation you were in rather than an empty pane that
    # fills in a second later.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "say hello"
    Then the conductor transcript should show a row of kind "agent" saying "hello back"
    When I reload the page
    And I enter conductor mode
    Then the conductor transcript should show a row of kind "agent" saying "hello back"
    And there should be no page errors

  Scenario: A message sent while the agent is working is marked queued
    # Nothing is held on this side — the message really is at the agent, next
    # in line — so the mark is a fact about the agent's queue, and it comes off
    # by itself when the turn in front of it ends.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "work slowly"
    And I send the conductor the prompt "say hello"
    Then the conductor transcript should mark a user row "queued"
    And the conductor transcript should show a row of kind "agent" saying "hello back"
    And the conductor transcript should mark no user row "queued"
    And there should be no page errors

  Scenario: An agent that refuses the turn leaves the conversation ready
    # A turn the agent answers with an error is a turn that ENDED, not an agent
    # that has gone: the next message goes to the same agent.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "refuse this"
    Then the conductor transcript should mark a user row "refused"
    And the conductor status should read "idle"
    When I send the conductor the prompt "say hello"
    Then the conductor transcript should show a row of kind "agent" saying "hello back"
    And there should be no page errors

  Scenario: The transcript follows the conversation, and lets go when you read
    # THE RULE IS THE SCROLLBACK'S, and a chat obeys it or is unusable. The
    # fixture streams thirty chunks, a paragraph at a time — several pane-fuls
    # — and the view has to be at the end when they stop, which it can only be
    # by having followed every one of them. A rule that asks the container
    # "are you at the end?" AFTER drawing a chunk fails here on the first
    # paragraph taller than its slack: the column grew under a view that did
    # not move, so the honest measurement says "scrolled up" about content
    # that landed a millisecond ago, and the answer runs off the bottom.
    #
    # THE OTHER HALF IS THE READER'S. Once somebody scrolls up to read
    # something, nothing may drag them back — so the view stays exactly where
    # the wheel left it, and the way back is OFFERED (the terminal's own pill,
    # the same affordance in both places) rather than taken for them.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "say a lot"
    Then the conductor transcript should show a row of kind "agent" saying "line 30"
    And the conductor transcript should be scrolled to the bottom
    And the conductor should not offer the way back to the bottom
    When I scroll the conductor transcript up
    Then the conductor transcript should stay where the reader left it
    And the conductor should offer the way back to the bottom
    When I take the way back to the bottom
    Then the conductor transcript should be scrolled to the bottom
    And the conductor should not offer the way back to the bottom
    And there should be no page errors

  Scenario: Picking a work and going back leaves a scrolled-up chat exactly where it was
    # THE WORKS SIDE IS NOT THE CHAT'S BUSINESS. A reader who scrolled up in a
    # long conversation to read something must be exactly there after a work
    # is picked and the board comes back — the chat filters to the work while
    # it is picked, so a view that threw the reading position away on the way
    # to the board left them at the top.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "say a lot"
    And I send the conductor the prompt "say a lot"
    And I send the conductor the prompt "say a lot"
    Then the conductor transcript should show a row of kind "agent" saying "line 30"
    When I ask the conductor to open the work "one"
    And I open the work card
    And the chat should be about the work
    And my message "say a lot" should be out of sight
    And I go back to all the works
    When I scroll the conductor transcript up
    And I scroll the conductor transcript up
    And I note where the conductor transcript is scrolled
    And I open the work card
    And the chat should be about the work
    And my message "say a lot" should be out of sight
    And I go back to all the works
    Then the conductor transcript should be scrolled where I noted
    And there should be no page errors

  Scenario: Picking a work and going back leaves a following chat at the bottom
    # The other half: a reader at the end is following, and nothing on the
    # works side may unpin them from it. Opening the work draws its question
    # card in the chat once the work's record arrives, which can be after the
    # rows that name it: a follower sees the card too.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "say a lot"
    Then the conductor transcript should show a row of kind "agent" saying "line 30"
    And the conductor transcript should be scrolled to the bottom
    When I ask the conductor to open the work "two"
    Then the conductor transcript should be scrolled to the bottom
    When I open the work card
    And I go back to all the works
    Then the conductor transcript should be scrolled to the bottom
    And the conductor should not offer the way back to the bottom
    And there should be no page errors

  Scenario: The composer's box fits one line, grows, and only then scrolls
    # One short line used to bring up a scrollbar: the auto-grow set the
    # box's height to `scrollHeight`, which leaves out the border, so the box
    # was two pixels shorter than its own text. A long message must still
    # grow the box to its maximum and scroll past it.
    When I create a terminal
    And I enter conductor mode
    When I type "lkjhn" into the conductor's box
    Then the conductor's box should not scroll
    When I note the conductor's box height
    And I paste a long message into the conductor's box
    Then the conductor's box should be taller than I noted
    And the conductor's box should scroll
    And there should be no page errors

  Scenario: The mouse wheel scrolls the chat after a work is picked and left
    # The report was about the wheel after picking a work and coming back.
    # A real wheel notch over the transcript must move the view, and the view
    # must stay where it landed rather than snapping back to the bottom.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "say a lot"
    Then the conductor transcript should show a row of kind "agent" saying "line 30"
    When I ask the conductor to open the work "one"
    And I open the work card
    And I go back to all the works
    When I note where the conductor transcript is scrolled
    And I scroll the conductor transcript up
    Then the conductor transcript should stay where the reader left it
    And the conductor should offer the way back to the bottom
    And there should be no page errors

  Scenario: A mermaid block in an answer draws once it is complete
    # The fixture streams a six-item list, then a mermaid block over several
    # pieces (the closing fence on its own), then words for a few seconds more.
    # The block is code while it grows and a diagram once its fence closes; the
    # diagram landing rewrites the row with its text unchanged, which must
    # neither unfold the list above it nor leave the end of the conversation
    # below the fold.
    When I create a terminal
    And I enter conductor mode
    And I send the conductor the prompt "draw a diagram"
    Then the conductor transcript should show a row of kind "agent" saying "it stay put."
    And the conductor agent row saying "after the diagram" should show a painted diagram
    And the conductor agent row saying "after the diagram" should show no diagram error
    And the conductor agent row saying "after the diagram" should still fold its long list
    And the conductor transcript should be scrolled to the bottom
    And there should be no page errors

  Scenario: A table in an answer renders as a table, even while it streams
    # The fixture streams a table cut inside its header row, its delimiter row
    # and a body row. Until the delimiter row is whole the lines are not yet a
    # table, and they must not show as raw pipes meanwhile. Once in, the table
    # keeps its column alignment and the formatting in its cells, and a column
    # too wide for the chat scrolls the table sideways instead of widening the
    # conversation.
    When I create a terminal
    And I enter conductor mode
    And I watch the conductor's replies for a table shown as text
    And I send the conductor the prompt "show a table"
    Then the conductor transcript should show a row of kind "agent" saying "all green."
    And the conductor agent row saying "after the table" should show a table aligned "left center right none"
    And the conductor agent row saying "after the table" should keep the formatting in its table cells
    And the conductor agent row saying "after the table" should scroll its table sideways inside the chat
    And the conductor's replies should never have shown a table as text
    And there should be no page errors
