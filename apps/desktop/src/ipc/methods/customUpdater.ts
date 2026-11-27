import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  DesktopCustomUpdateRunT3CodeInputSchema,
  DesktopCustomUpdateStateSchema,
} from "@t3tools/contracts";

import * as DesktopCustomUpdater from "../../updates/DesktopCustomUpdater.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getCustomUpdateState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CUSTOM_UPDATE_GET_STATE_CHANNEL,
  payload: Schema.Undefined,
  result: DesktopCustomUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.customUpdate.getState")(function* () {
    const updater = yield* DesktopCustomUpdater.DesktopCustomUpdater;
    return yield* updater.getState;
  }),
});

export const setCustomUpdateDirectory = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CUSTOM_UPDATE_SET_DIRECTORY_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: DesktopCustomUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.customUpdate.setDirectory")(function* (directory) {
    const updater = yield* DesktopCustomUpdater.DesktopCustomUpdater;
    return yield* updater.setDirectory(directory);
  }),
});

export const checkCustomUpdates = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CUSTOM_UPDATE_CHECK_CHANNEL,
  payload: Schema.Undefined,
  result: DesktopCustomUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.customUpdate.check")(function* () {
    const updater = yield* DesktopCustomUpdater.DesktopCustomUpdater;
    return yield* updater.check;
  }),
});

export const updateCustomDshPet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CUSTOM_UPDATE_DSH_PET_CHANNEL,
  payload: Schema.Undefined,
  result: DesktopCustomUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.customUpdate.updateDshPet")(function* () {
    const updater = yield* DesktopCustomUpdater.DesktopCustomUpdater;
    return yield* updater.updateDshPet;
  }),
});

export const updateCustomT3Code = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CUSTOM_UPDATE_T3CODE_CHANNEL,
  payload: Schema.optional(DesktopCustomUpdateRunT3CodeInputSchema),
  result: DesktopCustomUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.customUpdate.updateT3Code")(function* (input) {
    const updater = yield* DesktopCustomUpdater.DesktopCustomUpdater;
    return yield* updater.updateT3Code(input);
  }),
});

export const launchCustomInstaller = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CUSTOM_UPDATE_LAUNCH_INSTALLER_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.customUpdate.launchInstaller")(function* () {
    const updater = yield* DesktopCustomUpdater.DesktopCustomUpdater;
    return yield* updater.launchInstaller;
  }),
});
