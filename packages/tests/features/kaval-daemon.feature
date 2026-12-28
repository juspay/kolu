Feature: kaval daemon lifecycle (B2 — the door)
  The server is a client of a kaval daemon it spawns. When the daemon dies
  mid-session the canvas must say so honestly — an explicit degraded state,
  visibly distinct from "you have no terminals" (#1034's empty-canvas lie).

  # @kaval-restart: this scenario SIGKILLs the worker's kaval daemon, leaving the
  # server degraded. The tagged After hook (support/hooks.ts) reboots the server
  # so the worker is healthy again for any later scenario the queue assigns it.
  @kaval-restart
  Scenario: Killing kaval mid-session shows the honest degraded canvas
    Given the terminal is ready
    When the kaval daemon is killed
    Then the degraded canvas is shown

  # W3.2 — the "Running daemons" leak diagnostic. Under a LOCAL binding the bound host IS
  # this machine, so the dialog shows exactly ONE group (the bound host's kavals, live one
  # badged "in use by kolu") and NOT a second "this machine, not the bound host" group — no
  # two lists for one truth. The bound-host list rides padiSurface's `hostInventory` member,
  # so it works identically over a remote ssh binding (proven in remotePadiSsh.test.ts).
  Scenario: The running-daemons list shows one group locally (no duplicate this-machine group)
    Given the terminal is ready
    When I open the kaval rail dialog
    Then the running-daemons list shows one group with the live kaval, no duplicate local group

  # W2.2 — "Restart kaval" recycles KAVAL, not padi. The button force-recycles the
  # terminal daemon (padi's `lifecycle.recycleKaval` procedure → capture → drain →
  # recycle kaval → restore) while padi itself stays up. This is the DEAD-kaval
  # arm: kaval is SIGKILLed first, then the degraded canvas' Restart spawns a
  # fresh kaval — its gate pid changes, padi's does not — and the session
  # captured before the kill comes back by itself, with no card to press.
  @kaval-restart
  Scenario: Restarting a DEGRADED kaval spawns a fresh daemon, keeps padi up, and brings the session back
    Given the terminal is ready
    When I capture the padi and kaval daemon pids
    And the kaval daemon is killed
    Then the degraded canvas is shown
    When I restart kaval from the degraded canvas
    Then the warming canvas is shown while kaval restarts
    And the restore card is not offered until kaval is connected
    When I press the create terminal shortcut while kaval restarts
    Then no terminal is created while kaval is warming
    Then the daemon returns to running
    And the kaval daemon has been recycled with a fresh pid
    And the padi daemon pid is unchanged
    And there should be 1 workspace switcher entries
    And the session restore card should not be shown
    And there should be no page errors

  # Restart is the REPLACE verb: it ends on a different kaval process or fails by
  # name. A record whose start instant cannot match (what a wall-clock step leaves)
  # must not turn the press into an adoption of the same process.
  @kaval-restart
  Scenario: Restart replaces a daemon whose pid record no longer matches
    Given the terminal is ready
    When I capture the padi and kaval daemon pids
    And the kaval daemon's pid record is given a start time that cannot match
    And I open the kaval rail dialog
    And I restart kaval from the rail dialog
    Then the daemon returns to running
    And the captured kaval process is gone
    And padi named the captured kaval through the kernel, not the gate-less recovery
    And the kaval daemon has been recycled with a fresh pid
    And the padi daemon pid is unchanged
    And there should be 1 workspace switcher entries
    And the session restore card should not be shown
    And there should be no page errors

  # A present record with nothing usable in it: no record names the serving
  # daemon, so the restart meets it through the gate-less recovery — and must
  # still replace it, proven by the daemon's own pid and the kernel's word.
  @kaval-restart
  Scenario: Restart replaces a daemon that has no usable pid record
    Given the terminal is ready
    When I capture the padi and kaval daemon pids
    And the kaval daemon's pid record is emptied
    And I open the kaval rail dialog
    And I restart kaval from the rail dialog
    Then the daemon returns to running
    And the captured kaval process is gone
    And padi stopped the captured kaval as a daemon no pid record named, its record read as malformed
    And the kaval daemon has been recycled with a fresh pid
    And the padi daemon pid is unchanged
    And there should be 1 workspace switcher entries
    And the session restore card should not be shown
    And there should be no page errors

  # A serving daemon keeps its record: a removed gate file is linked back.
  @kaval-restart
  Scenario: A terminal daemon puts its pid record back when it is removed
    Given the terminal is ready
    When I capture the padi and kaval daemon pids
    And the kaval daemon's pid record is removed
    Then the kaval daemon's pid record comes back naming the same pid
    And the kaval daemon still has the same pid
    And there should be no page errors

  # W2.2 — the LIVE-but-stuck arm, the crux of the fix. A running (not dead) kaval
  # must still be RECYCLED by Restart — killed + respawned — not adopted. The old
  # `daemon.restart` → drain path ADOPTED a live kaval, so a wedged-but-alive daemon
  # was never un-wedged; `recycleKaval` (always-recycle) kills it. Proof: with the
  # daemon healthy, Restart from the rail dialog CHANGES the kaval gate pid while
  # the padi gate pid stays put, and the live session comes back by itself.
  @kaval-restart
  Scenario: Recycling kaval with a split does not spuriously re-parent it and keeps it visible
    Given the terminal is ready
    When I create a sub-terminal via command palette
    Then the sub-panel should be visible
    And the restored split sub-terminal should be visible
    When I capture the padi and kaval daemon pids
    And I start recording error toasts
    And I open the kaval rail dialog
    And I restart kaval from the rail dialog
    Then the warming canvas is shown while kaval restarts
    Then the daemon returns to running
    And the kaval daemon has been recycled with a fresh pid
    And the padi daemon pid is unchanged
    And no "Failed to set parent" error toast should have been shown
    And there should be 1 workspace switcher entries
    And the session restore card should not be shown
    And the sub-panel should be visible
    And the restored split sub-terminal should be visible
    And there should be no page errors

  # The slow-daemon notice (juspay/kolu#2452). A daemon that ACCEPTS and answers
  # nothing for a while used to be restarted; now padi waits, says so, and leaves
  # it alone. SIGSTOP is the reproduction the incident itself presented: the
  # socket keeps accepting, and every supervision probe goes unanswered until the
  # pause ends. The notice must appear WHILE it is slow and go when it answers
  # again — with the same pid, because nothing was restarted.
  @kaval-restart
  Scenario: A paused terminal daemon is reported as slow, and nothing is restarted
    Given the terminal is ready
    When I pause the kaval daemon for 20 seconds
    Then the slow-daemon notice should be visible
    And the slow-daemon notice should go away
    And the kaval daemon still has the same pid
    And there should be no page errors
