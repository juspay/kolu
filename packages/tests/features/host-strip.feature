Feature: Desktop host chip row
  The desktop `HostSelectorStrip` measures its own row with a
  `ResizeObserver` and seats as many host chips as fit, folding the rest
  into a trailing "⋯ +N" overflow trigger. The scenario sets the desktop
  width itself — 1920x1080 — rather than inheriting the harness default, so
  what the row is measured against is stated here: at that width two chips
  fit with room to spare, so BOTH must sit in
  `[data-testid="host-chip-row"]` and no overflow trigger may exist.

  This is the end-to-end guard for the measurement itself. With one host the
  strip looks right even when the measurement never happens — the active
  host is the one mandatory chip, so `computeVisibleHosts` seats it however
  negative the budget is (`hostOverflow.ts`). It takes a SECOND pool member
  for a dead measurement to become visible: the guest folds into "⋯ +1"
  while the window is wide open.

  The second member is added over the product's own `hosts/add` root
  procedure — the same call the strip's "+ add a host" popover makes — so
  the pool has a second host-map entry. Membership, not reachability, is
  what the strip renders: `buildEntry` is synchronous and defers the dial
  into the session's own reconnect loop ("an unreachable seed host surfaces
  as a `failed` entry, never a boot throw", `server/src/index.ts`), so an
  entry whose ssh target can never resolve is still a full member with a
  chip, a width and a seat. The target is therefore an RFC 2606 `.invalid`
  name, which no resolver ever answers: the scenario provisions nothing,
  reaches no machine and logs in nowhere. The guest is removed again in an
  `After` hook, because pool membership is persisted server-side and would
  otherwise outlive the scenario.

  Background:
    Given the terminal is ready

  @guest-host
  Scenario: Two pool hosts both seat as chips at desktop width
    When I resize the viewport to 1920x1080
    And an unreachable guest host joins the pool
    Then the host chip row should seat the local host and the guest host
    And there should be no host overflow trigger
    And there should be no page errors
