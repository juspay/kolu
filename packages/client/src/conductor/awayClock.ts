/** THE CLOCK TIME AN AWAY ENDS, on the BROWSER's clock — the server stamps an
 *  instant and knows nothing of the time zone the person reads it in.
 *
 *  One spelling for the two places that say when it ends (the header's switch
 *  and the chrome tab's hover), so they cannot drift into two ways of saying
 *  the same time. */
export function awayEndsAt(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}
