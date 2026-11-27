export type ComposerRestingBlockId = "effort" | "mode";

/**
 * Where the permissions chip shows, whether trailing blocks overflow, and which controls answer
 * the composer.effort and composer.mode shortcuts. The model picker's footer always holds
 * Permissions, so the chip only shows while the mode differs from the default.
 */
export function resolveComposerControlsOwnership(input: {
  /** Permissions hide while the mode is the default, or while the new-thread strip names it. */
  readonly matchesDefault: boolean;
  readonly collapsed: boolean;
  readonly hasEffortBlock?: boolean;
  /** How many trailing blocks the width measurement moved into the overflow menu. */
  readonly measuredHiddenBlockCount: number;
}) {
  const hasEffortBlock = input.hasEffortBlock ?? false;
  const accessDisplay = input.matchesDefault
    ? ("hidden" as const)
    : input.collapsed
      ? ("icon" as const)
      : ("label" as const);
  const showModeBlock = accessDisplay !== "hidden";
  const blockIds: Array<ComposerRestingBlockId> = [
    ...(hasEffortBlock ? (["effort"] as const) : []),
    ...(showModeBlock ? (["mode"] as const) : []),
  ];
  const hiddenCount = Math.min(Math.max(0, input.measuredHiddenBlockCount), blockIds.length);
  const hiddenBlockIds = hiddenCount > 0 ? blockIds.slice(blockIds.length - hiddenCount) : [];
  const overflowShowsEffort = hiddenBlockIds.includes("effort");
  const overflowShowsPermissions = hiddenBlockIds.includes("mode");
  const effortChipVisible = hasEffortBlock && !overflowShowsEffort;
  return {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: hiddenBlockIds.length,
    hiddenBlockIds,
    overflowShowsEffort,
    overflowShowsPermissions,
    effortChipVisible,
    /** When the standalone effort chip is hidden or absent, the model picker answers composer.effort. */
    pickerOwnsEffortShortcut: !effortChipVisible,
    /** Without a visible chip or an overflow menu holding it, the model picker answers composer.mode. */
    pickerOwnsModeShortcut: !overflowShowsPermissions && (accessDisplay === "hidden" || !showModeBlock),
  };
}
