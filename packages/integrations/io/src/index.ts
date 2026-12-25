/** kolu-io — filesystem and I/O primitives for Kolu.
 *
 *  Standalone integration package with no `kolu-*` dependencies — only
 *  third-party packages and the Node stdlib. Consumers across the workspace
 *  can adopt these primitives without taking a feature-package dependency. */

export {
  createDirFilenameWatcher,
  DIR_FILENAME_POLL_MS,
  type DirFilenameWatcher,
  type DirFilenameWatcherConfig,
  type DirWatcherRow,
  distinctAskerLabels,
  listDirWatcherRows,
  type WatchAsker,
} from "./refcounted-dir-watcher.ts";

export {
  CHILD_WINDOW_MS,
  type ChildCauseCount,
  type ChildKindRow,
  childKind,
  type ChildrenReading,
  type ChildTally,
  createChildTally,
  installChildMeter,
  meterSyncChild,
  readChildren,
  runInChildScope,
} from "./child-meter.ts";

export {
  type Measured,
  measured,
  summarizeTimings,
  type TimingSummary,
  unmeasured,
} from "./measured.ts";

export {
  DEFAULT_APPEND_POLL_MS,
  subscribeFileAppends,
  type SubscribeFileAppendsOpts,
} from "./file-append-watcher.ts";

export {
  COALESCE_DEBOUNCE_MS,
  COALESCE_MAX_WAIT_MS,
  createCoalesceSchedule,
  type CoalesceSchedule,
  type CoalesceScheduleOpts,
} from "./coalesce-schedule.ts";

export { watchDirWhenReady } from "./dir-appear-watcher.ts";

export {
  type ProcessSnapshot,
  readProcessSnapshot,
} from "./process-snapshot.ts";

export {
  type PathAbsence,
  pathAbsenceOf,
} from "./real-path.ts";

export {
  countProcessesInside,
  isInsideFolder,
  type ProcessesInside,
  readProcessesInside,
} from "./processes-inside.ts";

export { type StampedCache, stampedCache } from "./stamped-read.ts";

export { readOpenFileNames } from "./open-files.ts";
