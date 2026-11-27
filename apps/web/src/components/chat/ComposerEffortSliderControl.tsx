import {
  getDescriptorStringValue,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { msg, T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, GaugeIcon, PaletteIcon } from "lucide-react";
import {
  type ChangeEvent,
  type CSSProperties,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import { resolveComposerReasoningControl } from "./ComposerModelEffort";
import { takeOpenTarget, useComposerMenuProps } from "./composerEventScope";
import {
  clamp01,
  EFFORT_SLIDER_PALETTES,
  EFFORT_SLIDER_SPARKLES,
  EFFORT_SLIDER_THUMB_RADIUS,
  type EffortSliderPaletteId,
  effortTextColors,
  energyForPosition,
  getEffortSliderPreferencesSnapshot,
  indexForPosition,
  knobOffsetCss,
  paletteColorAt,
  positionForIndex,
  starPlaybackRate,
  subscribeEffortSliderPreferences,
  updateEffortSliderPreferences,
} from "./effortSlider.logic";
import { EffortSliderUltracodeCanvas } from "./EffortSliderUltracodeCanvas";
import { EffortGlyph, resolveEffortGlyph } from "./EffortGlyph";
import {
  getTraitsSectionVisibility,
  type TraitsSelectionInput,
  ULTRATHINK_IN_BODY_NOTE,
  useTraitsSelection,
} from "./TraitsPicker";
import { useComposerMenuState } from "./useComposerMenuState";

export interface EffortSliderOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly isDefault?: boolean | undefined;
}

export type EffortSliderModel =
  | {
      readonly kind: "select";
      readonly descriptor: Extract<ProviderOptionDescriptor, { type: "select" }>;
      readonly label: string;
      readonly options: ReadonlyArray<EffortSliderOption>;
      readonly currentId: string;
      readonly currentIndex: number;
      readonly displayLabelOverride: string | null;
      readonly locked: boolean;
      readonly glyph: ReturnType<typeof resolveEffortGlyph>;
    }
  | {
      readonly kind: "boolean";
      readonly descriptor: Extract<ProviderOptionDescriptor, { type: "boolean" }>;
      readonly label: string;
      readonly options: ReadonlyArray<EffortSliderOption>;
      readonly currentId: "off" | "on";
      readonly currentIndex: 0 | 1;
      readonly displayLabelOverride: null;
      readonly locked: false;
      readonly glyph: {
        readonly count: number;
        readonly filled: number;
        readonly special: null;
        readonly label: string;
      };
    };

export function resolveEffortSliderModel(
  traits: TraitsSelectionInput | null,
  resolve: MessageResolver,
): EffortSliderModel | null {
  if (!traits) return null;
  const visibility = getTraitsSectionVisibility({ ...traits, resolve });
  if (visibility.modelIsUnavailable) return null;
  const control = resolveComposerReasoningControl(
    visibility.selectDescriptors,
    visibility.booleanDescriptors,
  );
  if (!control) return null;

  if (control.kind === "boolean") {
    const offLabel = resolve(msg("Off", { $context: "option state" }));
    const onLabel = resolve(msg("On", { $context: "option state" }));
    const currentIndex = control.descriptor.currentValue === true ? 1 : 0;
    const options: ReadonlyArray<EffortSliderOption> = [
      { id: "off", label: offLabel },
      { id: "on", label: onLabel },
    ];
    return {
      kind: "boolean",
      descriptor: control.descriptor,
      label: control.descriptor.label,
      options,
      currentId: currentIndex === 1 ? "on" : "off",
      currentIndex,
      displayLabelOverride: null,
      locked: false,
      glyph: {
        count: 2,
        filled: currentIndex === 1 ? 2 : 0,
        special: null,
        label: options[currentIndex]!.label,
      },
    };
  }

  const choices = selectableProviderOptionChoices(control.descriptor);
  if (choices.length < 2) return null;

  const modelSelection =
    traits.instanceId && traits.model
      ? { instanceId: traits.instanceId, model: traits.model, options: traits.modelOptions ?? [] }
      : null;
  const isPrimary = control.descriptor.id === visibility.primarySelectDescriptor?.id;
  const promptControlled = visibility.ultrathinkPromptControlled && isPrimary;
  const currentId = promptControlled
    ? "ultrathink"
    : (getDescriptorStringValue(control.descriptor, modelSelection, traits.reportedModelSelection) ??
      choices.find((option) => option.isDefault)?.id ??
      choices[0]!.id);
  const foundIndex = choices.findIndex((option) => option.id === currentId);
  const currentIndex = promptControlled
    ? choices.length - 1
    : foundIndex >= 0
      ? foundIndex
      : Math.max(
          0,
          choices.findIndex((option) => option.isDefault),
        );
  const glyph = resolveEffortGlyph(control.descriptor, currentId);

  return {
    kind: "select",
    descriptor: control.descriptor,
    label: control.descriptor.label,
    options: choices.map((option) => ({
      id: option.id,
      label: option.label,
      description: option.description,
      isDefault: option.isDefault,
    })),
    currentId,
    currentIndex,
    displayLabelOverride: promptControlled ? "Ultrathink" : null,
    locked: visibility.ultrathinkInBodyText && isPrimary,
    glyph,
  };
}

const PALETTE_LABELS: Readonly<Record<EffortSliderPaletteId, string>> = {
  classic: msg("Classic", { $context: "effort slider palette" }),
  amethyst: msg("Amethyst", { $context: "effort slider palette" }),
  glacier: msg("Glacier", { $context: "effort slider palette" }),
  ember: msg("Ember", { $context: "effort slider palette" }),
};

const PALETTE_IDS = Object.keys(EFFORT_SLIDER_PALETTES) as ReadonlyArray<EffortSliderPaletteId>;

export function ComposerEffortSliderControl(props: {
  readonly traits: TraitsSelectionInput;
  readonly effortDisplay: EffortDisplay;
  readonly size: ComposerControlSize;
  readonly popupAlign: "start" | "end";
  readonly hidden: boolean;
  readonly disabled?: boolean | undefined;
  readonly shortcutLabel?: string | null | undefined;
  readonly ownsEffortShortcut: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const composerFloatingLayerProps = useComposerMenuProps();
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [open, setOpen] = useComposerMenuState(props.hidden || props.disabled);
  const [showStylePanel, setShowStylePanel] = useState(false);
  const [dragState, setDragState] = useState<{
    readonly scopeKey: string;
    readonly position: number;
    readonly index: number;
  } | null>(null);
  const [failedEffectKey, setFailedEffectKey] = useState<string | null>(null);

  const prefs = useSyncExternalStore(
    subscribeEffortSliderPreferences,
    getEffortSliderPreferencesSnapshot,
    getEffortSliderPreferencesSnapshot,
  );
  const traits = useTraitsSelection(props.traits);
  const model = resolveEffortSliderModel(props.traits, messages);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const sliderInputRef = useRef<HTMLInputElement>(null);
  const pointerRef = useRef<{ readonly id: number } | null>(null);
  const dragPositionRef = useRef<number | null>(null);
  const suppressNextChangeRef = useRef(false);

  const scopeKey = `${props.traits.instanceId ?? ""}:${props.traits.model ?? ""}:${model?.descriptor.id ?? ""}`;
  const dragPosition = dragState?.scopeKey === scopeKey ? dragState.position : null;
  const draftIndex = dragState?.scopeKey === scopeKey ? dragState.index : null;
  const effectKey = `${scopeKey}:${prefs.palette}:${prefs.maxEffect}`;
  const ultraFailed = failedEffectKey === effectKey;

  const optionCount = model?.options.length ?? 0;
  const displayedIndex = model ? (draftIndex ?? model.currentIndex) : 0;
  const displayedOption = model?.options[displayedIndex] ?? model?.options[0] ?? null;
  const shownPosition =
    dragPosition ?? (model ? positionForIndex(displayedIndex, optionCount) : 0);
  const atMax = Boolean(model && optionCount > 1 && displayedIndex === optionCount - 1);
  const energy = !open || optionCount <= 1 ? 0 : energyForPosition(shownPosition);
  const ultraActive = Boolean(
    open && atMax && prefs.maxEffect === "ultracode" && !reducedMotion && !ultraFailed,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs CSS sparkle animation playbackRate with slider energy without restarting phases
  useEffect(() => {
    if (!open || reducedMotion || ultraActive) return;
    const stars = railRef.current?.querySelectorAll(".t3-effort-slider-sparkle");
    if (!stars) return;
    const rate = starPlaybackRate(energy);
    for (const star of stars) {
      for (const animation of star.getAnimations?.() ?? []) {
        if (
          !("animationName" in animation) ||
          animation.animationName !== "t3-effort-star-travel"
        ) {
          continue;
        }
        if (typeof animation.updatePlaybackRate === "function") {
          animation.updatePlaybackRate(rate);
        }
      }
    }
  }, [energy, open, reducedMotion, ultraActive]);

  if (!model || !displayedOption) return null;

  const paletteColors = EFFORT_SLIDER_PALETTES[prefs.palette];
  const activeColor = paletteColorAt(shownPosition, paletteColors);
  const fillBackground = `linear-gradient(90deg, ${paletteColors[0]}, ${activeColor})`;
  const knobLeft = knobOffsetCss(shownPosition);
  const fillWidth = shownPosition <= 0 ? "0px" : knobLeft;
  const starCount = Math.round(18 * energy);

  const triggerOption = model.options[model.currentIndex] ?? model.options[0]!;
  const triggerLabel = model.displayLabelOverride ?? triggerOption.label;
  const triggerPosition = positionForIndex(model.currentIndex, optionCount);
  const triggerColors = effortTextColors(triggerPosition, model.currentId, prefs.palette);
  const triggerColorStyle = triggerColors
    ? ({
        "--t3-effort-text-light": triggerColors.light,
        "--t3-effort-text-dark": triggerColors.dark,
      } as CSSProperties)
    : undefined;

  const displayedLabel =
    draftIndex === null && model.displayLabelOverride
      ? model.displayLabelOverride
      : displayedOption.label;
  const popoverColors = effortTextColors(shownPosition, displayedOption.id, prefs.palette);
  const popoverColorStyle = {
    ...(popoverColors
      ? {
          "--t3-effort-text-light": popoverColors.light,
          "--t3-effort-text-dark": popoverColors.dark,
        }
      : {}),
    "--t3-effort-accent": activeColor,
    "--t3-effort-gradient": `linear-gradient(90deg, ${paletteColors.join(",")})`,
  } as CSSProperties;

  const interactionDisabled = Boolean(props.disabled || model.locked || optionCount <= 1);
  const showTriggerLabel =
    props.effortDisplay === "label" || model.glyph === null || model.glyph.special !== null;
  const accessibleTriggerLabel = gt("{option}: {value}", {
    option: model.label,
    value: triggerLabel,
  });
  const tooltipLabel = [accessibleTriggerLabel, props.shortcutLabel].filter(Boolean).join(" · ");

  const commitIndex = (nextIndex: number) => {
    if (interactionDisabled) return;
    const clampedIndex = Math.max(0, Math.min(optionCount - 1, nextIndex));
    const nextOption = model.options[clampedIndex];
    if (!nextOption) return;
    if (nextOption.id === model.currentId && !model.displayLabelOverride) return;
    if (model.kind === "boolean") {
      traits.changeBoolean(model.descriptor.id, nextOption.id === "on");
    } else {
      traits.changeSelect(model.descriptor, nextOption.id);
    }
  };

  const updateDragFromClientX = (clientX: number): number | null => {
    const rect = railRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= EFFORT_SLIDER_THUMB_RADIUS * 2) return null;
    const position = clamp01(
      (clientX - rect.left - EFFORT_SLIDER_THUMB_RADIUS) /
        (rect.width - EFFORT_SLIDER_THUMB_RADIUS * 2),
    );
    dragPositionRef.current = position;
    setDragState({
      scopeKey,
      position,
      index: indexForPosition(position, optionCount),
    });
    return position;
  };

  const clearDrag = () => {
    pointerRef.current = null;
    dragPositionRef.current = null;
    setDragState(null);
  };

  const handlePointerDown = (event: PointerEvent<HTMLInputElement>) => {
    if (
      interactionDisabled ||
      pointerRef.current ||
      event.isPrimary === false ||
      (event.button !== undefined && event.button !== 0)
    ) {
      return;
    }
    event.preventDefault();
    event.currentTarget.focus();
    pointerRef.current = { id: event.pointerId };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not map to an active browser pointer id.
    }
    updateDragFromClientX(event.clientX);
  };

  const handlePointerMove = (event: PointerEvent<HTMLInputElement>) => {
    if (pointerRef.current?.id !== event.pointerId) return;
    updateDragFromClientX(event.clientX);
  };

  const handlePointerUp = (event: PointerEvent<HTMLInputElement>) => {
    if (pointerRef.current?.id !== event.pointerId) return;
    const position = updateDragFromClientX(event.clientX) ?? dragPositionRef.current;
    clearDrag();
    // Suppress any trailing native range `change` dispatched right after pointerup.
    suppressNextChangeRef.current = true;
    queueMicrotask(() => {
      suppressNextChangeRef.current = false;
    });
    if (position !== null) {
      commitIndex(indexForPosition(position, optionCount));
    }
  };

  const handlePointerCancel = (event: PointerEvent<HTMLInputElement>) => {
    if (pointerRef.current?.id !== event.pointerId) return;
    clearDrag();
  };

  const handleRangeChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (interactionDisabled || pointerRef.current || suppressNextChangeRef.current) return;
    commitIndex(Number(event.currentTarget.value));
  };

  const showIndividualLabels = optionCount <= 5;
  const edgeOptions = showIndividualLabels
    ? model.options.map((option, index) => ({ option, index }))
    : [
        { option: model.options[0]!, index: 0 },
        { option: model.options[optionCount - 1]!, index: optionCount - 1 },
      ];

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (props.disabled) {
          setOpen(false);
          return;
        }
        setOpen(nextOpen);
        if (!nextOpen) {
          clearDrag();
        }
      }}
      onOpenChangeComplete={(isOpen) => {
        const target = takeOpenTarget(triggerRef.current);
        if (isOpen && (!isCoarsePointer || target === "effort")) {
          sliderInputRef.current?.focus({ preventScroll: true });
        }
      }}
    >
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <ComposerControl
                ref={triggerRef}
                size={props.size}
                disabled={props.disabled}
                aria-label={accessibleTriggerLabel}
                data-composer-effort-slider-trigger="true"
                data-composer-shortcut={props.ownsEffortShortcut ? "composer.effort" : undefined}
                className={cn(
                  "group/effort-trigger shrink-0 whitespace-nowrap data-popup-open:bg-accent data-popup-open:text-foreground",
                  props.size === "xs" && "text-xs!",
                )}
              />
            }
          />
        }
        label={tooltipLabel}
        disabled={open}
      >
        <span
          className={cn(
            "t3-effort-text flex min-w-0 items-center",
            props.size === "xs" ? "gap-1" : "gap-1.5",
          )}
          style={triggerColorStyle}
        >
          {model.glyph ? (
            <EffortGlyph
              count={model.glyph.count}
              filled={model.glyph.filled}
              size={props.size}
            />
          ) : (
            <ComposerControlIcon icon={GaugeIcon} size={props.size} className="text-current" />
          )}
          {showTriggerLabel ? (
            <span data-composer-control-label className="max-w-24 truncate">
              {triggerLabel}
            </span>
          ) : null}
          <ChevronDownIcon
            aria-hidden="true"
            data-composer-control-chevron
            className="size-3 text-muted-foreground transition-transform duration-150 group-data-popup-open/effort-trigger:rotate-180"
          />
        </span>
      </SharedTooltipTrigger>

      <PopoverPopup
        {...composerFloatingLayerProps}
        ref={popupRef}
        side="top"
        align={props.popupAlign}
        sideOffset={8}
        padding="none"
        touchBackdrop
        initialFocus={isCoarsePointer ? popupRef : sliderInputRef}
      >
        <div
          data-composer-effort-slider-popover="true"
          className="flex w-68 max-w-[calc(100vw-1.5rem)] flex-col gap-2.5 p-3"
          style={popoverColorStyle}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-muted-foreground text-xs">
              {atMax && !model.locked ? gt("Deeper thinking") : model.label}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {displayedOption.isDefault && draftIndex === null && !model.displayLabelOverride ? (
                <span className="text-muted-foreground/75 text-2xs">
                  {gt("Default", { $context: "marks the default option" })}
                </span>
              ) : null}
              <strong className="t3-effort-text font-semibold text-xs">{displayedLabel}</strong>
              <button
                type="button"
                aria-label={gt("Slider appearance")}
                aria-expanded={showStylePanel}
                onClick={() => setShowStylePanel((current) => !current)}
                className={cn(
                  "flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  showStylePanel && "bg-accent text-foreground",
                )}
              >
                <PaletteIcon aria-hidden="true" className="size-3.5" />
              </button>
            </div>
          </div>

          <div
            ref={railRef}
            className="t3-effort-slider-rail"
            data-dragging={dragPosition !== null ? "true" : "false"}
            data-energy={energy > 0 ? "true" : "false"}
            data-ultracode={ultraActive ? "true" : "false"}
            style={
              {
                "--t3-effort-energy": energy,
                "--t3-effort-stars-opacity": energy > 0 ? 0.6 + 0.4 * energy : 0,
              } as CSSProperties
            }
          >
            <div className="t3-effort-slider-groove" aria-hidden="true">
              <div className="t3-effort-slider-track" />
              <div
                className="t3-effort-slider-fill"
                style={{ width: fillWidth, background: fillBackground }}
              >
                {/* Keep classic stars and WebGL2 dot-matrix mutually exclusive so neither bleeds through. */}
                {ultraActive ? (
                  <EffortSliderUltracodeCanvas
                    color={paletteColors[2]}
                    onFailure={() => setFailedEffectKey(effectKey)}
                  />
                ) : (
                  <>
                    <div className="t3-effort-slider-bloom">
                      <div className="t3-effort-slider-sweep" />
                    </div>
                    <div className="t3-effort-slider-sparkles" aria-hidden="true">
                      {EFFORT_SLIDER_SPARKLES.map((sparkleStyle) => (
                        <span
                          key={`${sparkleStyle["--spark-y"]}:${sparkleStyle["--spark-delay"]}`}
                          className="t3-effort-slider-sparkle"
                          data-visible={
                            EFFORT_SLIDER_SPARKLES.indexOf(sparkleStyle) < starCount
                              ? "true"
                              : "false"
                          }
                          style={{
                            ...sparkleStyle,
                            visibility:
                              EFFORT_SLIDER_SPARKLES.indexOf(sparkleStyle) < starCount
                                ? "visible"
                                : "hidden",
                          }}
                        >
                          <span className="t3-effort-slider-sparkle-dot" />
                        </span>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="t3-effort-slider-knob" aria-hidden="true" style={{ left: knobLeft }}>
              <div className="t3-effort-slider-knob-face" />
            </div>

            <div className="t3-effort-slider-ticks" aria-hidden="true">
              {model.options.map((option, index) => (
                <span
                  key={option.id}
                  className="t3-effort-slider-tick"
                  data-active={index <= displayedIndex ? "true" : "false"}
                />
              ))}
            </div>

            <input
              ref={sliderInputRef}
              type="range"
              className="t3-effort-slider-input"
              min={0}
              max={Math.max(0, optionCount - 1)}
              step={1}
              value={displayedIndex}
              disabled={interactionDisabled}
              aria-label={model.label}
              aria-valuetext={displayedLabel}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              onChange={handleRangeChange}
            />
          </div>

          <div className="flex items-center justify-between gap-1">
            {edgeOptions.map(({ option, index }) => {
              const active = index === displayedIndex;
              return (
                <button
                  key={option.id}
                  type="button"
                  disabled={interactionDisabled}
                  aria-pressed={active}
                  onClick={() => commitIndex(index)}
                  className={cn(
                    "min-w-0 cursor-pointer truncate rounded-sm px-1 py-0.5 text-2xs outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60",
                    active ? "t3-effort-text font-medium" : "text-muted-foreground",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          {model.locked ? (
            <p className="text-muted-foreground text-xs leading-4">
              {messages(ULTRATHINK_IN_BODY_NOTE)}
            </p>
          ) : displayedOption.description ? (
            <p className="text-muted-foreground text-xs leading-4">
              {displayedOption.description}
            </p>
          ) : null}

          {showStylePanel ? (
            <div
              data-effort-slider-style-panel="true"
              className="flex flex-col gap-2 border-t border-border/70 pt-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs">
                  <T>Palette</T>
                </span>
                <div className="flex items-center gap-1">
                  {PALETTE_IDS.map((paletteId) => {
                    const colors = EFFORT_SLIDER_PALETTES[paletteId];
                    const selected = prefs.palette === paletteId;
                    return (
                      <button
                        key={paletteId}
                        type="button"
                        aria-label={messages(PALETTE_LABELS[paletteId])}
                        aria-pressed={selected}
                        onClick={() => updateEffortSliderPreferences({ palette: paletteId })}
                        className={cn(
                          "flex cursor-pointer items-center rounded-md border p-1 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          selected
                            ? "border-primary bg-accent"
                            : "border-transparent hover:bg-accent/60",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className="block h-2.5 w-6 rounded-sm"
                          style={{
                            background: `linear-gradient(90deg, ${colors[0]}, ${colors[1]}, ${colors[2]})`,
                          }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs">
                  <T>Max level effect</T>
                </span>
                <div className="flex rounded-md bg-input/40 p-0.5">
                  {(["classic", "ultracode"] as const).map((effect) => {
                    const selected = prefs.maxEffect === effect;
                    return (
                      <button
                        key={effect}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setFailedEffectKey(null);
                          updateEffortSliderPreferences({ maxEffect: effect });
                        }}
                        className={cn(
                          "cursor-pointer rounded-sm px-2 py-0.5 text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          selected
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {effect === "classic" ? <T>Stardust</T> : <T>Ultracode</T>}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
