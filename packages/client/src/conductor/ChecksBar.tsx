/** A PULL REQUEST'S CHECKS, AS A BAR — passed, failed and running in one
 *  glance, from the live tally. The three segments are proportional; the
 *  tooltip says the counts. Nothing is drawn when there is no tally: a bar of
 *  nothing teaches nothing. */

import type { Component } from "solid-js";
import type { ChecksTally } from "./prReadings";

const ChecksBar: Component<{ tally: ChecksTally }> = (props) => {
  const width = (count: number): string =>
    `${props.tally.total === 0 ? 0 : (100 * count) / props.tally.total}%`;
  return (
    <span
      data-testid="work-checks-bar"
      data-pass={props.tally.pass}
      data-fail={props.tally.fail}
      data-pending={props.tally.pending}
      title={`${props.tally.pass} passed · ${props.tally.fail} failed · ${props.tally.pending} running`}
      class="flex h-[5px] w-16 shrink-0 overflow-hidden rounded-full bg-edge-bright"
    >
      <b
        class="block h-full bg-ok"
        style={{ width: width(props.tally.pass) }}
      />
      <b
        class="block h-full bg-danger"
        style={{ width: width(props.tally.fail) }}
      />
      <b
        class="block h-full bg-attention motion-safe:animate-pulse"
        style={{ width: width(props.tally.pending) }}
      />
    </span>
  );
};

export default ChecksBar;
