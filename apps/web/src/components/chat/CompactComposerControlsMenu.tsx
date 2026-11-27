import type { RuntimeMode } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { memo, useRef } from "react";
import { EllipsisIcon } from "lucide-react";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { focusRequestedPermission, useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";
import { resolveEffortSliderModel } from "./ComposerEffortSliderControl";
import { type TraitsSelectionInput, ULTRATHINK_IN_BODY_NOTE, useTraitsSelection } from "./TraitsPicker";

function OverflowEffortSection(props: { readonly traits: TraitsSelectionInput }) {
  const messages = useMessages();
  const traits = useTraitsSelection(props.traits);
  const model = resolveEffortSliderModel(props.traits, messages);
  if (!model) return null;

  return (
    <MenuGroup>
      <MenuGroupLabel>{model.label}</MenuGroupLabel>
      {model.locked ? (
        <div className="px-2 pb-1.5 text-muted-foreground/80 text-xs">
          {messages(ULTRATHINK_IN_BODY_NOTE)}
        </div>
      ) : null}
      <MenuRadioGroup
        value={model.currentId}
        onValueChange={(value) => {
          if (model.locked) return;
          if (model.kind === "boolean") {
            traits.changeBoolean(model.descriptor.id, value === "on");
          } else {
            traits.changeSelect(model.descriptor, value);
          }
        }}
      >
        {model.options.map((option) => (
          <MenuRadioItem key={option.id} value={option.id} closeOnClick disabled={model.locked}>
            <span className="flex w-full min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </MenuGroup>
  );
}

export const CompactComposerControlsMenu = memo(function CompactComposerControlsMenu(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  showEffort?: boolean;
  traits?: TraitsSelectionInput | null;
  showPermissions: boolean;
  size?: "sm" | "xs";
  /** Close the portaled popup when its trigger hides. */
  hidden?: boolean;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const composerFloatingLayerProps = useComposerMenuProps();
  const size = props.size ?? "sm";
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const showEffort = Boolean(props.showEffort && props.traits);

  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => focusRequestedPermission(isOpen, triggerRef.current)}
    >
      <MenuTrigger
        render={
          <ComposerControl
            ref={triggerRef}
            size={size}
            className="shrink-0"
            aria-label={gt("More composer controls")}
            data-composer-shortcut={props.showPermissions ? "composer.mode" : undefined}
          />
        }
      >
        <ComposerControlIcon icon={EllipsisIcon} size={size} />
      </MenuTrigger>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        {showEffort && props.traits ? <OverflowEffortSection traits={props.traits} /> : null}
        {showEffort && props.showPermissions ? <MenuSeparator /> : null}
        {props.showPermissions ? (
          <ComposerPermissionsSection
            runtimeMode={props.runtimeMode}
            runtimeModeOptions={props.runtimeModeOptions}
            onRuntimeModeChange={props.onRuntimeModeChange}
          />
        ) : null}
      </MenuPopup>
    </Menu>
  );
});
