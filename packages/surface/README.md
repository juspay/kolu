# @kolu/surface

A small framework for typed reactive state in SolidJS clients backed by an
[Effect RPC](https://effect.website) streaming server. Declare a surface once —
cells, collections, streams, events, and procedures — and the framework derives
the flat `RpcGroup`, wires the server, and binds the client hooks. You stop
hand-writing fetch → subscribe → reconcile → reconnect and just read the values.

```ts
import { defineSurface } from "@kolu/surface/define";
import { Schema } from "effect";

const Load = Schema.Struct({ avg: Schema.Number });
const Proc = Schema.Struct({ command: Schema.String });

export const surface = defineSurface({
  cells: { load: { schema: Load, default: { avg: 0 } } },
  collections: { processes: { keySchema: Schema.Number, schema: Proc } },
  procedures: {
    proc: {
      kill: {
        input: Schema.Struct({ pid: Schema.Number }),
        output: Schema.Struct({ ok: Schema.Boolean }),
      },
    },
  },
});
// surface.group — one Rpc per member verb, tagged `surface/<member>/<verb>`.
```

Part of the kolu monorepo — `"@kolu/surface": "workspace:*"`. The SolidJS layer
(`@kolu/surface/solid`) runs on Solid 2: `solid-js` 2 and `@solidjs/web` 2. Its
`.use()` views open their stream on the flush after they are created, so a
value reads `undefined` (and `pending()` reads `true`) until the first frame.

An accessor-input `.use()` answers for the standing input alone: each fact it
publishes is stamped with the input it was read for, so a new input reads
`undefined`, no `error()`, not `complete()` and `pending()` from the pass the
input changes in, with no reset write. A failure the fresh subscription
reports while it opens is the new input's own: `error()` keeps it. The new
input's first frame is a value, never an `updated`/`changed` change.

## Docs

The four-quadrant home is **[kolu.dev/surface](https://kolu.dev/surface)**:

- Tutorial — [Your first surface](https://kolu.dev/surface/your-first-surface)
- Reference — [@kolu/surface](https://kolu.dev/surface/ref-surface)
- Explanation — [Why surfaces](https://kolu.dev/surface/why-surfaces) · [Reactive honesty](https://kolu.dev/surface/reactive-honesty)

Parameterized snapshot/delta streams also expose
`client.streams.X.useCollection(input, descriptor)`: a read-only collection
view shared by equal static inputs and released with its last Solid owner.
It uses the existing delta fold, retry fence, subscription cache and health
registry; ordinary accessor-input `.use()` remains per consumer.

`@kolu/surface/solid` also exports the repo's one chunked fold — `joinChunks`
/ `joinRows` / `foldEach` — for a list of more rows than a single memo may
read without Solid judging it wide, and `copyKeys`, the narrow copy of a
subscription's key array those folds start from; the Reference page has the
shapes.

A suite in another package drives a view through `@kolu/surface/solid/testlib`
— the hand-driven source, the deltas harness and its `settle` — rather than
re-writing them, and no product runtime imports that door.
